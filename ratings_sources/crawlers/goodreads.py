from crawlers.transport import fetch_sync, active_transport
"""Goodreads HTTP 기반 크롤러"""

import json
import re
import urllib.parse
import urllib.request

from bs4 import BeautifulSoup

from .base_http import BaseHttpCrawler
from .utils import is_isbn, title_score, book_node, valid_rating, count_number, candidate_score


class GoodreadsCrawler(BaseHttpCrawler):
    """
    Goodreads 크롤러 (HTTP 기반 - 브라우저 불필요)

    상세 페이지의 JSON-LD에서 평점/리뷰 수 추출.
    ISBN과 제목 검색을 별도 메서드로 분리하여 인터페이스 명확화.
    """

    name = "goodreads"
    base_url = "https://www.goodreads.com"
    rating_scale = 5  # Goodreads는 5점 만점
    user_agent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"

    def __init__(self):
        super().__init__()
        self._cached_rating: float | None = None
        self._cached_review_count: int = 0

    def _fetch_with_redirect(self, url: str, retries: int = 0) -> tuple[str, str]:
        """
        URL에서 HTML 가져오기 (리다이렉트 추적, 재시도 지원)

        Args:
            url: 요청 URL
            retries: 재시도 횟수 (기본 2회)

        Returns:
            (html, final_url) - 최종 URL과 HTML 내용
        """
        response = fetch_sync(url, {"User-Agent": self.user_agent,
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9"})
        if response is not None:
            return response.text, response.url
        import time

        last_error = None
        for attempt in range(retries + 1):
            try:
                req = urllib.request.Request(url)
                headers = {
                    "User-Agent": self.user_agent,
                    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                    "Accept-Language": "en-US,en;q=0.9",
                }
                for k, v in headers.items():
                    req.add_header(k, v)

                with urllib.request.urlopen(req, timeout=8) as resp:
                    final_url = resp.geturl()
                    content = resp.read()
                    try:
                        html = content.decode("utf-8")
                    except UnicodeDecodeError:
                        html = content.decode("latin-1", errors="replace")

                return html, final_url
            except Exception as e:
                last_error = e
                if attempt < retries:
                    time.sleep(1)  # 재시도 전 1초 대기
                    continue
                raise last_error

    def is_identifier(self, query: str) -> bool:
        """ISBN 형식인지 확인"""
        return is_isbn(query)

    def search_by_identifier(self, identifier: str) -> tuple[str | None, str]:
        """
        ISBN으로 직접 조회 (1회 요청)

        https://www.goodreads.com/book/isbn/{isbn} 형식으로 직접 접근.
        상세 페이지로 리다이렉트되어 바로 데이터 추출 가능.

        Args:
            identifier: ISBN-10 또는 ISBN-13

        Returns:
            (book_url, book_title) 또는 (None, "") if not found
        """
        # 하이픈 제거
        isbn_clean = identifier.replace("-", "").replace(" ", "")
        url = f"https://www.goodreads.com/book/isbn/{isbn_clean}"

        try:
            html, final_url = self._fetch_with_redirect(url)
        except Exception:
            return None, ""

        # 상세 페이지에서 제목과 평점 추출
        title, rating, review_count = self._parse_detail_page(html)
        if not self._strict_isbn and self._expected_title and self.rating_count == 0:
            # A title comparison may search another verified edition of this
            # work. An explicit user ISBN still retains its unrated edition.
            return None, ""
        if title and self.verify_detail(BeautifulSoup(html, "html.parser"), title, identifier):
            self._rating_loaded = True
            self._cached_rating = rating
            self._cached_review_count = review_count
            return final_url, title

        transport = active_transport()
        if transport:
            transport.diagnostics[self.name] = {"isbn_detail_title": title,
                "isbn_failure": self.failure_status,
                "expected_title": self._expected_title,
                "expected_author": self._expected_author[:2] if isinstance(self._expected_author,list) else self._expected_author}

        return None, ""

    def search_by_keyword(self, keyword: str) -> tuple[str | None, str]:
        """
        제목으로 검색 (검색 결과 파싱)

        https://www.goodreads.com/search?q={title} 형식으로 검색.
        검색 결과에서 첫 번째 책 URL 추출.

        Args:
            keyword: 책 제목

        Returns:
            (book_url, book_title) 또는 (None, "") if not found
        """
        transport=active_transport()
        if transport:
            transport.diagnostics.setdefault(self.name,{}).update({'query':keyword,'expected_author':self._expected_author})
        # Native header search exposes a public Book autocomplete response.
        # It carries exact work rating counts, title, author and Book IDs in
        # one response, so a work query need not request a blocked detail page.
        # It does not prove an explicit ISBN or expose written review counts.
        if self._expected_author and not is_isbn(self._original_query or keyword):
            author = self._expected_author
            author = author[0] if isinstance(author, (tuple, list)) else author
            rows = []
            for term in dict.fromkeys([keyword, f"{keyword} {author}"]):
                url = f"{self.base_url}/book/auto_complete?format=json&q={urllib.parse.quote(term)}"
                try:
                    payload, _ = self._fetch_with_redirect(url)
                    matches = json.loads(payload)
                    if isinstance(matches, list):
                        rows.extend(matches)
                except Exception:
                    continue
            found = self._autocomplete_aggregate(json.dumps(rows), keyword)
            if found:
                return found

        encoded_title = urllib.parse.quote(keyword)
        search_url = f"https://www.goodreads.com/search?q={encoded_title}&tab=books&filter=title"

        try:
            html, final_url = self._fetch_with_redirect(search_url)
        except Exception:
            return None, ""

        # 검색 결과가 상세 페이지로 리다이렉트된 경우 (정확한 매칭)
        if "/book/show/" in final_url:
            book_title, rating, review_count = self._parse_detail_page(html)
            if book_title and title_score(keyword, book_title) and self.verify_detail(BeautifulSoup(html, "html.parser"), book_title, keyword):
                self._rating_loaded = True
                self._cached_rating = rating
                self._cached_review_count = review_count
                return final_url, book_title
            return None, ""

        # 검색 결과 페이지에서 첫 번째 책 찾기
        soup = BeautifulSoup(html, "html.parser")

        # 검색 결과 테이블에서 책 링크 찾기
        links = soup.select("a.bookTitle, [data-testid='book-item-title'] a") or soup.select('a[href*="/book/show/"]')
        def score(link):
            container = link.find_parent("tr") or link.find_parent(class_="Book") or link.parent
            authors = ", ".join(a.get_text(" ", strip=True) for a in container.select('a[href*="/author/show/"]'))
            if not re.search(r'\b(?:band|vol(?:ume)?\.?|part)\s+(?:[IVX]+|\d+)\b',keyword,re.I) and re.search(r'\s[-–—:]\s*(?:band|vol(?:ume)?\.?|part)\s+(?:[IVX]+|\d+)\b',link.get_text(' ',strip=True),re.I):
                return 0
            # Some server-rendered variants omit the byline. The detail Book
            # node must still prove the known author before a rating is used.
            return candidate_score(keyword, link.get_text(" ", strip=True), authors,
                                   self._expected_author if authors else None)
        def support(link):
            container = link.find_parent("tr") or link.find_parent(class_="Book") or link.parent
            counter=container.select_one('[data-testid="book-item-ratings-count"], .minirating')
            # Some responses put the population in the row's accessibility
            # label instead of the expected counter. Stay inside this Book
            # row; ranking hints never become exact output counts.
            text=' '.join([counter.get_text(' ',strip=True) if counter else '',
                           container.get_text(' ',strip=True),
                           *[node.get('aria-label','') for node in container.select('[aria-label]')]])
            # Rounded search counts are ranking hints only. Exact output
            # counts always come from the selected Book's detail aggregate.
            matches=re.findall(r'([\d,.]+)\s*(k|m|thousand|million)?\s*ratings?\b',text,re.I)
            if not matches:
                return 0
            return max(float(value.replace(',',''))*{'k':1000,'m':1000000,'thousand':1000,'million':1000000}.get(unit.lower(),1)
                       for value,unit in matches)
        book_link = max((link for link in links if score(link)), key=lambda link:(support(link),score(link)), default=None)
        transport = active_transport()
        if transport:
            transport.diagnostics.setdefault(self.name, {}).update({"query": keyword,
                "page_title": soup.title.get_text() if soup.title else None,
                "candidates": [{"title":a.get_text(" ",strip=True),"score":score(a),"ranking_ratings":support(a)} for a in links[:6]],
                "total_candidates":len(links)})
        if book_link and not score(book_link):
            book_link = None
        if book_link:
            book_url = book_link.get("href", "")
            if book_url and not book_url.startswith("http"):
                book_url = f"https://www.goodreads.com{book_url}"
            book_title = book_link.get_text(strip=True)
            self._selected_title = book_title
            return book_url, book_title

        if self._expected_author and not is_isbn(self._original_query or keyword):
            # Autocomplete has only five slots and can omit the real work.
            # A full title observed in the native result list is a discovery
            # query, never identity proof: its new Book response must still
            # independently match the known author before accepting stars.
            titles=[]
            for link in links:
                title=link.get_text(' ',strip=True)
                if title!=keyword and title not in titles and candidate_score(keyword,title,self._expected_author,self._expected_author):
                    titles.append(title)
            for title in titles[:2]:
                try:
                    url=f'{self.base_url}/book/auto_complete?format=json&q={urllib.parse.quote(title)}'
                    payload,_=self._fetch_with_redirect(url)
                    found=self._autocomplete_aggregate(payload,keyword)
                    if found:
                        return found
                except Exception:
                    continue

        if not links and not re.search(r"no\s+(?:books|results)\s+(?:were\s+)?found|did not match any books",soup.get_text(" ",strip=True),re.I):
            self.failure_status="parse_error"

        return None, ""

    def _autocomplete_aggregate(self, payload, keyword):
        rows = json.loads(payload)
        if not isinstance(rows, list):
            return None
        transport=active_transport()
        if transport:
            transport.diagnostics.setdefault(self.name,{})['autocomplete_candidates']=[{
                'title':row.get('bookTitleBare') or row.get('title'),'author':row.get('author'),
                'book_id':row.get('bookId'),'work_id':row.get('workId'),'url':row.get('bookUrl'),
                'ratings_count':row.get('ratingsCount')} for row in rows[:8] if isinstance(row,dict)]
        candidates=[]
        for row in rows:
            if not isinstance(row, dict):
                continue
            title=row.get('bookTitleBare') or row.get('title')
            author=row.get('author',{})
            author=author.get('name','') if isinstance(author,dict) else ''
            identifier=str(row.get('bookId',''))
            work_id=str(row.get('workId',''))
            href=row.get('bookUrl','')
            if not isinstance(title,str) or not isinstance(href,str) or not identifier.isdigit() or not work_id.isdigit():
                continue
            parsed=urllib.parse.urlsplit(urllib.parse.urljoin(self.base_url,href))
            if (parsed.scheme!='https' or parsed.netloc!='www.goodreads.com'
                    or not re.fullmatch(r'/book/show/'+re.escape(identifier)+r'(?:[.-][^/]*)?',parsed.path)):
                continue
            score=candidate_score(keyword,title,author,self._expected_author)
            if (not score or (not re.search(r'\b(?:band|vol(?:ume)?\.?|part)\s+(?:[IVX]+|\d+)\b',keyword,re.I)
                    and re.search(r'\s[-–—:]\s*(?:band|vol(?:ume)?\.?|part)\s+(?:[IVX]+|\d+)\b',title,re.I))):
                continue
            count=row.get('ratingsCount')
            if isinstance(count,bool) or not re.fullmatch(r'\d+',str(count)):
                continue
            rating=valid_rating(row.get('avgRating'),5)
            if rating is None:
                continue
            candidates.append((int(count),score,title,author,identifier,rating,work_id))
        if not candidates:
            return None
        count,_,title,author,identifier,rating,work_id=max(candidates,key=lambda row:(row[0],row[1]))
        self.rating_count=count
        self.text_review_count=None
        self.book_author=author
        self._cached_rating=rating if count else None
        self._cached_review_count=count
        self._rating_loaded=self.count_observed=True
        transport=active_transport()
        if transport:
            transport.diagnostics.setdefault(self.name,{}).update({'method':'verified_autocomplete_aggregate',
                'work_id':work_id,'query':keyword,'eligible_candidates':len(candidates)})
        return f'{self.base_url}/book/show/{identifier}',title

    def _parse_detail_page(self, html: str) -> tuple[str, float | None, int]:
        """
        상세 페이지에서 제목, 평점, 리뷰 수 추출

        Returns:
            (title, rating, review_count)
        """
        soup = BeautifulSoup(html, "html.parser")

        # 제목 추출
        title = ""
        title_elem = soup.select_one('h1[data-testid="bookTitle"]')
        if title_elem:
            title = title_elem.get_text(strip=True)
        else:
            # 대체 셀렉터
            title_elem = soup.select_one("h1.Text__title1")
            if title_elem:
                title = title_elem.get_text(strip=True)

        node = book_node(soup, title) or {}
        aggregate = node.get("aggregateRating", {})
        rating = valid_rating(aggregate.get("ratingValue"), 5, aggregate.get("bestRating"))
        self.rating_count = count_number(aggregate.get("ratingCount"))
        self.text_review_count = count_number(aggregate.get("reviewCount"))
        if rating is None:
            element = soup.select_one('div[class*="RatingStatistics"] span[class*="RatingStars"]')
            if element:
                match = re.search(r"([\d.]+)\s*out of\s*5", element.get("aria-label", ""))
                rating = valid_rating(match.group(1), 5) if match else None
        for selector, field in [('span[data-testid="ratingsCount"]', 'rating_count'), ('span[data-testid="reviewsCount"]', 'text_review_count')]:
            element = soup.select_one(selector)
            match = re.search(r"([\d,]+)", element.get_text()) if element else None
            if match and getattr(self, field) is None:
                setattr(self, field, count_number(match.group(1)))
        if self.rating_count == 0:
            rating = None
        return title, rating, self.rating_count if self.rating_count is not None else self.text_review_count or 0

    async def get_rating(self, url: str) -> tuple[float | None, int]:
        """
        상세 페이지에서 평점/리뷰 수 추출

        search_book에서 이미 추출했으면 캐시 반환,
        아니면 상세 페이지 다시 접근.
        """
        # 캐시된 값이 있으면 반환
        if self._rating_loaded or self._cached_rating is not None:
            self.logger.debug("캐시된 평점 사용", rating=self._cached_rating)
            self.logger.rating_complete(
                self._cached_rating, self._cached_review_count, method="json-ld",
                rating_scale=self.rating_scale
            )
            return self._cached_rating, self._cached_review_count

        # 상세 페이지 접근
        try:
            html, _ = self._fetch_with_redirect(url)
        except Exception:
            self.logger.rating_complete(None, 0, method="json-ld", rating_scale=self.rating_scale)
            return None, 0

        title, rating, review_count = self._parse_detail_page(html)
        expected = self._expected_title or getattr(self, "_selected_title", None)
        if not self.verify_detail(BeautifulSoup(html, "html.parser"), title, expected):
            transport = active_transport()
            if transport:
                node = book_node(BeautifulSoup(html, "html.parser"), title) or {}
                transport.diagnostics.setdefault(self.name,{}).update({"detail_title":title,"detail_author":node.get("author"),"detail_failure":self.failure_status})
            return None, 0
        self._rating_loaded = True
        self.logger.rating_complete(rating, review_count, method="json-ld", rating_scale=self.rating_scale)
        return rating, review_count
