from crawlers.transport import fetch_sync
"""알라딘 API 기반 크롤러"""

import html
import json
import os
import time
import urllib.parse
import urllib.request

from .base_http import BaseHttpCrawler
from .utils import title_score, is_isbn, clean_isbn, author_matches, candidate_score, book_node, valid_rating, count_number, isbn_matches
from models.book import PlatformRating
from bs4 import BeautifulSoup
import re


def parse_public_edition(html_text, isbn):
    """Read only the identified Korean product, never related-book widgets."""
    soup = BeautifulSoup(html_text, "html.parser")
    identifier = soup.select_one('meta[property="books:isbn"]')
    if not identifier or not isbn_matches(isbn, [identifier.get("content", "")]):
        return None
    record = book_node(soup, "") or {}
    title = record.get("name")
    byline = record.get("author") or []
    names = [entry["name"] for entry in (byline if isinstance(byline, list) else [byline])
             if isinstance(entry, dict) and entry.get("name")]
    # JSON-LD sometimes lists the first writer only. Use the explicitly
    # labelled author group from this product, never translators or blurbs.
    credits = soup.select_one("li.Ere_sub2_title")
    if credits:
        authors, mark, _ = credits.get_text(strip=True).partition("(지은이)")
        if mark and "(" not in authors:
            names.extend(part.strip() for part in authors.split(",") if part.strip())
    writer = ", ".join(dict.fromkeys(part.strip() for name in names for part in name.split(",")))
    if not title or not writer:
        return None
    aggregate = record.get("aggregateRating") or {}
    scale = aggregate.get("bestRating")
    score = valid_rating(aggregate.get("ratingValue"), 10, scale) if scale is not None else None
    ratings = count_number(aggregate.get("ratingCount"))
    counts = {}
    for anchor in soup.select('a[href]'):
        match = re.fullmatch(r"(100자평|리뷰)\s*\(([\d,]+)\)", anchor.get_text(strip=True))
        if match:
            counts.setdefault(match[1], count_number(match[2]))
    if ratings == 0 or (score == 0 and not any(counts.values())):
        score = None
    original = soup.find('a', string=re.compile(r"^\s*원제\s*[:：]"))
    original_title = re.sub(r"\s*\(\d{4}년\)\s*$", "", re.split(r"[:：]", original.get_text(strip=True), 1)[1]).strip() if original else None
    roman_names = [part.strip() for name in names for part in name.split(",")
                   if re.fullmatch(r"[A-Za-zÀ-ž][A-Za-zÀ-ž .’'\-]+", part.strip())]
    publication = soup.select_one('meta[itemprop="datePublished"]')
    date = record.get("datePublished") or (publication and publication.get("content")) or ""
    if original_title and re.search(r"[ぁ-ヿ一-龥]", original_title):
        native_names = [part.strip() for part in writer.split(",") if re.fullmatch(r"[ぁ-ヿ一-龥々・ ]+", part.strip())]
        roman_names = native_names or roman_names
    publisher = record.get("publisher")
    return {"title": title, "author": writer, "isbn": identifier["content"],
            "year": str(date)[:4],
            "url": f"https://www.aladin.co.kr/shop/wproduct.aspx?ISBN={isbn}",
            "rating": score, "rating_count": ratings, "text_review_count": counts.get("리뷰"),
            "short_review_count": counts.get("100자평"), "original_title": original_title,
            "original_author": roman_names, "publisher": publisher.get("name") if isinstance(publisher, dict) else None}


def public_edition(isbn):
    from .transport import active_transport
    def read():
        url = f"https://www.aladin.co.kr/shop/wproduct.aspx?ISBN={clean_isbn(isbn)}"
        crawler = AladinCrawler()
        page = crawler._fetch_html(url)
        edition = parse_public_edition(page, isbn)
        if edition:
            return edition
        # Some ISBN links return the store home page (HTTP 200). Only
        # follow a numeric product identifier on the same store, then
        # revalidate the ISBN on the product page itself.
        search = f"{crawler.base_url}/search/wsearchresult.aspx?SearchTarget=Book&SearchWord={clean_isbn(isbn)}"
        results = BeautifulSoup(crawler._fetch_html(search), "html.parser")
        for link in results.select(".ss_book_list a.bo3[href]")[:2]:
            target = urllib.parse.urlsplit(link["href"])
            if target.hostname not in (None, "www.aladin.co.kr") or target.path.lower() != "/shop/wproduct.aspx":
                continue
            product = urllib.parse.parse_qs(target.query).get("ItemId", [""])[0]
            if not re.fullmatch(r"[0-9]{1,12}", product):
                continue
            detail = f"{crawler.base_url}/shop/wproduct.aspx?ItemId={product}"
            candidate = parse_public_edition(crawler._fetch_html(detail), isbn)
            if candidate:
                return {**candidate, "url": detail}
        return None
    transport = active_transport()
    return transport.memo(("aladin-public-edition", isbn), read) if transport else read()


class AladinCrawler(BaseHttpCrawler):
    """알라딘 크롤러 (API 기반 - 브라우저 불필요)"""

    name = "aladin"
    base_url = "https://www.aladin.co.kr"
    rating_scale = 10

    def __init__(self):
        super().__init__()
        self.ttb_key = os.environ.get("ALADIN_TTB_KEY", "")
        if not self.ttb_key:
            # .env 파일에서 직접 읽기 시도
            env_path = os.path.join(os.path.dirname(__file__), "..", ".env")
            if os.path.exists(env_path):
                from dotenv import dotenv_values
                self.ttb_key = dotenv_values(env_path).get("ALADIN_TTB_KEY") or ""

    def _api_request(self, endpoint: str, params: dict) -> dict | None:
        """알라딘 API 호출"""
        params["ttbkey"] = self.ttb_key
        params["output"] = "js"  # JSON
        params["Version"] = "20131101"

        query_string = urllib.parse.urlencode(params)
        url = f"https://www.aladin.co.kr/ttb/api/{endpoint}?{query_string}"

        start = time.perf_counter()
        try:
            shared = fetch_sync(url, {"User-Agent": self.user_agent})
            if shared is not None:
                return json.loads(shared.text)
            opener = urllib.request.build_opener()
            opener.addheaders = [("User-Agent", self.user_agent)]
            response = opener.open(url, timeout=10)
            content = response.read().decode("utf-8")
            elapsed_ms = (time.perf_counter() - start) * 1000

            data = json.loads(content)
            self.logger.http_request(
                method="GET",
                url=url.replace(self.ttb_key, "***"),  # API 키 마스킹
                status=response.status,
                elapsed_ms=elapsed_ms,
                size=len(content),
                response_body=content,
            )
            return data
        except Exception as e:
            elapsed_ms = (time.perf_counter() - start) * 1000
            self.logger.http_error("GET", url.replace(self.ttb_key, "***"), str(e), elapsed_ms)
            return None

    async def search_book(self, query: str) -> tuple[str | None, str]:
        return self.search_book_sync(query)

    def _popular_product(self, query):
        """Native review ordering discovers older editions hidden by sales rank."""
        url=f'{self.base_url}/search/wsearchresult.aspx?SearchTarget=Book&SearchWord={urllib.parse.quote(query)}&SortOrder=4'
        try:
            soup=BeautifulSoup(self._fetch_html(url),'html.parser')
        except Exception:
            return None
        candidates=[]
        for row in soup.select('.ss_book_list'):
            link=row.select_one('a.bo3')
            if not link:
                continue
            title=link.get_text(' ',strip=True)
            lines=[li.get_text(' ',strip=True) for li in row.select('li')]
            author=next((line for line in lines if '(지은이)' in line),'')
            title_line=next((line for line in lines if title in line and '[국내도서]' in line),title)
            if not author or re.search(r'원작|각색|엮은이',author):
                continue
            if re.search(r'세트|전\s*\d+\s*권',title):
                continue
            if any(word in title_line and word not in query for word in ('청소년','어린이','논술','문학툰','만화','명작동화')):
                continue
            score=candidate_score(query,title,author,self._expected_author)
            count=next((int(m.group(1).replace(',','')) for line in lines
                        if (m:=re.search(r'\d+(?:\.\d+)?\s*\(\s*([\d,]+)\s*\)\s*\|?\s*세일즈포인트',line))),None)
            item_id=urllib.parse.parse_qs(urllib.parse.urlsplit(link.get('href','')).query).get('ItemId',[''])[0]
            if score and count is not None and item_id.isdigit():
                candidates.append((count,score,item_id,title))
        if not candidates:
            return None
        _,_,item_id,title=max(candidates)
        result=self._api_request('ItemLookUp.aspx',{'itemIdType':'ItemId','ItemId':item_id,'OptResult':'ratingInfo'})
        item=next((i for i in (result or {}).get('item',[]) if str(i.get('itemId'))==item_id),None)
        if not item or not candidate_score(query,item.get('title',''),item.get('author',''),self._expected_author):
            return None
        from .transport import active_transport
        transport=active_transport()
        if transport:
            transport.diagnostics[self.name]={'method':'verified_review_order','item_id':item_id,
                'candidates':[{'item_id':c[2],'count':c[0],'title':c[3]} for c in sorted(candidates,reverse=True)[:6]]}
        return {'item':[item]}

    def search_book_sync(self, query: str) -> tuple[str | None, str]:
        """책 검색 후 상세 페이지 URL과 itemId 반환"""
        self.logger.search_start(
            query,
            session_id=self._session_id,
            original_query=self._original_query,
            attempt=self._current_attempt,
        )

        if not self.ttb_key:
            self.logger.error("config_error", "TTB Key가 설정되지 않았습니다.")
            return None, ""

        params = {
            "Query": query,
            "QueryType": "Keyword",
            "MaxResults": 10,
            "SearchTarget": "Book",
        }

        if is_isbn(query):
            result = self._api_request("ItemLookUp.aspx", {
                "ItemId": clean_isbn(query),
                "itemIdType": "ISBN13" if len(clean_isbn(query)) == 13 else "ISBN",
            })
        else:
            result = self._popular_product(query) if getattr(self,'_prefer_popular_edition',False) else None
            if result is None:
                result = self._api_request("ItemSearch.aspx", params)
        if not result or not result.get("item"):
            self.logger.search_complete(
                query, found=False, method="api",
                session_id=self._session_id,
                original_query=self._original_query,
                attempt=self._current_attempt,
            )
            return None, ""

        # 검색어와 가장 잘 맞는 결과 선택 로직 개선
        import re
        import difflib

        def normalize(text):
            return re.sub(r"[\s\-_,\.\(\)\[\]]", "", text).lower()

        query_norm = normalize(query)
        best_item = None
        best_score = -1.0

        for item in result["item"]:
            title = item.get("title", "")
            if self._expected_author and not author_matches(self._expected_author, item.get("author", "")):
                continue
            relevance = candidate_score(query, title, item.get("author", ""), self._expected_author)
            if is_isbn(query):
                relevance = 1.0 if clean_isbn(query) in (item.get("isbn"), item.get("isbn13")) else 0.0
            if not relevance:
                continue
            title_norm = normalize(title)
            sales_point = float(item.get("salesPoint", 0))

            # 1. 제목 유사도 점수 (0~1)
            similarity = difflib.SequenceMatcher(None, query_norm, title_norm).ratio()
            score = relevance * 1000

            # 2. 완전 일치 / 주제목 일치 / 권수 매칭 보너스
            # 주제목 추출 (콜론이나 대시 앞부분)
            primary_title = re.split(r"[:\-]", title)[0].strip()
            primary_norm = normalize(primary_title)
            
            # [검색어] + [숫자/상/하] 형식 매칭 (예: "데미안" -> "데미안 1")
            volume_pattern = rf"^{query_norm}[\d상하 ]+" # 공백 허용
            
            if query_norm == title_norm:
                score += 50
            elif query_norm == primary_norm:
                score += 50  # 주제목이 일치하면 완전 일치로 간주
            elif re.match(volume_pattern, title_norm):
                score += 50  # 완전 일치와 동일한 보너스 부여 (SP로 결정되도록)
            elif query_norm in title_norm:
                score += 20

            # 3. 판매 지수 반영 (가중치 상향)
            import math
            if sales_point > 0:
                score += math.log10(sales_point) * 15
            # Category metadata can reveal an adaptation hidden by a short
            # product title. Prefer a general edition when one is available;
            # children's originals remain discoverable if all editions are so.
            category = item.get("categoryName", "")
            if not is_isbn(query) and any(k in category and k not in query for k in ("어린이", "청소년", "중학생")):
                score -= 150

            # 4. 제외 키워드 감점 (학습서, 중고 등)
            penalties = ["중학생", "초등", "어린이", "청소년", "워크북", "중고", "만화", "코믹스"]
            for p in penalties:
                if p in title:
                    score -= 30

            # 디버그 로그용
            self.logger.debug(f"Search match check: {title} (ID: {item.get('itemId')}, SP: {sales_point}) | score: {score:.2f}")

            if score > best_score:
                best_score = score
                best_item = item

        if not best_item or best_score < 30:  # 최소 점수 기준
            self.logger.search_complete(
                query, found=False, method="api",
                session_id=self._session_id,
                original_query=self._original_query,
                attempt=self._current_attempt,
            )
            return None, ""

        book_url = html.unescape(best_item.get("link", ""))
        publisher = best_item.get("publisher", "")
        book_title = best_item.get("title", "")
        if publisher:
            book_title = f"{book_title} ({publisher})"
        
        # itemId와 isbn13 저장 (get_rating, get_original_title_info에서 사용)
        self._current_item_id = best_item.get("itemId")
        self._current_isbn13 = best_item.get("isbn13")
        self._current_item = best_item

        self.logger.search_complete(
            query, found=True, title=book_title,
            product_id=str(self._current_item_id), method="api",
            session_id=self._session_id,
            original_query=self._original_query,
            attempt=self._current_attempt,
        )
        return book_url, book_title

    @staticmethod
    def _parse_author(author_str: str) -> tuple[str | None, bool]:
        """
        알라딘 저자 문자열에서 저자명과 번역서 여부 추출

        Args:
            author_str: "키코 야네라스 (지은이), 이소영 (옮긴이)" 형식

        Returns:
            (저자명, 번역서 여부) - 예: ("키코 야네라스", True)
        """
        import re
        is_translated = "옮긴이" in author_str
        match = re.match(r"(.+?)\s*\(지은이\)", author_str)
        if match:
            return match.group(1).strip(), is_translated
        return None, is_translated

    def _search_foreign_edition(self, author_korean: str) -> dict | None:
        """
        한국어 저자명으로 알라딘 해외도서 카탈로그에서 원서 검색

        Args:
            author_korean: 저자의 한국어 이름 (예: "키코 야네라스")

        Returns:
            {"title": str, "isbn13": str|None} 또는 None
        """
        params = {
            "Query": author_korean,
            "QueryType": "Author",
            "MaxResults": 5,
            "SearchTarget": "Foreign",
        }

        result = self._api_request("ItemSearch.aspx", params)
        if not result or not result.get("item"):
            return None

        item = result["item"][0]
        title = item.get("title", "")
        isbn13 = item.get("isbn13")
        self.logger.debug(f"해외도서 검색 결과: {title} (ISBN: {isbn13})")
        return {"title": title, "isbn13": isbn13} if title else None

    async def get_original_title_info(self, item_id: int | str | None = None) -> dict | None:
        """
        원서 제목, 저자, ISBN13 정보 조회

        조회 순서:
        1. ItemLookUp API의 originalTitle 필드
        2. 번역서인 경우: 알라딘 해외도서 카탈로그에서 저자명으로 원서 검색

        Args:
            item_id: 알라딘 상품 ID (None이면 마지막 검색 결과 사용)

        Returns:
            {"title": str|None, "author": str, "isbn13": str|None} 또는 None
        """
        if item_id is None:
            item_id = getattr(self, "_current_item_id", None)
        if not item_id:
            return None

        params = {
            "itemIdType": "ItemId",
            "ItemId": item_id,
            "OptResult": "ratingInfo",
        }

        current=getattr(self,'_current_item',{})
        result={'item':[current]} if current.get('subInfo',{}).get('ratingInfo') else self._api_request("ItemLookUp.aspx", params)
        if not result or not result.get("item"):
            self.logger.debug("original_title_not_found", reason="no_item_in_response")
            return None

        item = result["item"][0]
        sub_info = item.get("subInfo", {})
        original_title = sub_info.get("originalTitle") or None
        author = item.get("author", "")
        original_author, _ = self._parse_author(author)
        isbn13 = item.get("isbn13") or getattr(self, "_current_isbn13", None)

        self.logger.api_response("ItemLookUp.details", {"subInfo": sub_info, "author": author})

        if original_title:
            # HTML 엔티티 디코딩 (예: &#x00C9; -> É)
            original_title = html.unescape(original_title)
            # "(2009년)" 같은 연도 정보 제거
            import re
            original_title = re.sub(r"\s*\(\d{4}년?\)$", "", original_title).strip()
            self.logger.debug(f"원서 제목 추출: {original_title}")

        # 원서 제목이 없는 경우
        if not original_title:
            author_name, is_translated = self._parse_author(author)
            if not is_translated:
                # 번역서가 아닌 한국 원서 → 해외 플랫폼 검색 불필요
                return None
            # 번역서인 경우 → 알라딘 해외도서에서 저자명으로 원서 검색
            # An author's first foreign book is not evidence of this work.
            # Keep the Korean ISBN so Open Library can follow Edition -> Work.

        if not original_title and not isbn13:
            return None

        return {
            "title": original_title,
            "author": original_author or author,
            "isbn13": isbn13,
        }

    def get_original_title(self, item_id: int | str | None = None) -> str | None:
        """호환성을 위한 기존 메서드 (비동기 아님)"""
        # Note: 실제 정보는 crawl_all_platforms에서 비동기로 호출됨
        return None

    async def get_rating(self, url: str) -> tuple[float | None, int]:
        """ItemLookUp API로 평점/리뷰수 추출"""
        if not hasattr(self, "_current_item_id") or not self._current_item_id:
            self.logger.rating_complete(None, 0, method="api")
            return None, 0

        params = {
            "itemIdType": "ItemId",
            "ItemId": self._current_item_id,
            "OptResult": "ratingInfo",
        }

        current=getattr(self,'_current_item',{})
        result={'item':[current]} if current.get('subInfo',{}).get('ratingInfo') else self._api_request("ItemLookUp.aspx", params)
        if not result or not result.get("item"):
            self.logger.rating_complete(None, 0, method="api")
            return None, 0

        item = result["item"][0]
        sub_info = item.get("subInfo", {})
        rating_info = sub_info.get("ratingInfo", {})

        self.logger.api_response("ratingInfo", rating_info)

        rating = rating_info.get("ratingScore")
        # ratingCount: 별점 참여자 수 (commentReviewCount는 100자평 개수)
        from .utils import count_number
        self.rating_count = count_number(rating_info.get("ratingCount"))
        self.short_review_count = count_number(rating_info.get("commentReviewCount"))
        self.text_review_count = count_number(rating_info.get("myReviewCount"))
        review_count = self.rating_count or 0
        self.book_isbn = item.get("isbn13") or item.get("isbn")
        self.book_author = item.get("author")

        # API에서 ratingInfo가 없는 경우 customerReviewRank 사용
        if rating is None:
            rating = item.get("customerReviewRank")
            if rating is not None:
                rating = float(rating)

        self.logger.rating_complete(rating, review_count, method="api")
        return rating, review_count

    async def crawl(self, query: str, attempt: int = 1) -> PlatformRating | None:
        """
        책 검색부터 평점 추출까지 전체 플로우

        API 기반이므로 별도의 delay 불필요
        """
        self._current_attempt = attempt
        self.reset_result()
        start = time.perf_counter()
        try:
            book_url, book_title = await self.search_book(query)

            if not book_url:
                elapsed_ms = (time.perf_counter() - start) * 1000
                self.logger.crawl_complete(
                    query, success=False, elapsed_ms=elapsed_ms,
                    session_id=self._session_id,
                    original_query=self._original_query,
                    attempt=attempt,
                )
                return None

            rating, review_count = await self.get_rating(book_url)

            elapsed_ms = (time.perf_counter() - start) * 1000
            self.logger.crawl_complete(
                query,
                success=True,
                elapsed_ms=elapsed_ms,
                title=book_title,
                rating=rating,
                review_count=review_count,
                session_id=self._session_id,
                original_query=self._original_query,
                attempt=attempt,
            )

            return self.result_record(query, book_url, book_title, rating, review_count)
        except Exception as e:
            elapsed_ms = (time.perf_counter() - start) * 1000
            self.logger.error("crawl_failed", str(e), {"query": query})
            self.logger.crawl_complete(
                query, success=False, elapsed_ms=elapsed_ms,
                session_id=self._session_id,
                original_query=self._original_query,
                attempt=attempt,
            )
            return None
