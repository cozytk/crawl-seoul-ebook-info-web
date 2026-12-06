"""LibraryThing Work Info API with verified-ISBN and HTML fallbacks."""
from crawlers.transport import fetch_sync, FetchFailure, active_transport, librarything_api_delay

import base64
import json
import os
import random
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import cloudscraper
from bs4 import BeautifulSoup, Tag

from .base_http import BaseHttpCrawler
from .utils import is_isbn, clean_isbn, isbn13, isbn_matches, title_score, book_node, valid_rating, count_number


class LibraryThingCrawler(BaseHttpCrawler):
    """
    LibraryThing 크롤러 (HTTP 기반)

    공식 Work Info API를 먼저 조회하며 HTML은 보완 경로로 사용한다.
    """

    name = "librarything"
    base_url = "https://www.librarything.com"
    rating_scale = 5  # LibraryThing은 5점 만점

    def __init__(self):
        super().__init__()
        self._scraper = cloudscraper.create_scraper(
            browser={
                'browser': 'chrome',
                'platform': 'linux',
                'desktop': True
            }
        )
        
        self._cached_rating: float | None = None
        self._cached_review_count: int = 0
        self._site_blocked = False

    def _work_info(self, identifier: str) -> tuple[str | None, str]:
        """Official JSONP: exact ISBN -> work, 10-point score and review count.

        The API does not include title/author or number of star ratings. Display
        metadata comes from the upstream verified ISBN, never the copies field.
        Parse only the fixed callback's JSON; never execute returned Javascript.
        """
        clean = clean_isbn(identifier).upper()
        if not is_isbn(clean):
            return None, ""
        identifiers = list(dict.fromkeys(i for value in [clean, *getattr(self, "_related_isbns", ())]
                                        if (i := isbn13(value))))[:40]
        # A single upstream catalog work may be split into several LT works.
        # Batch only ISBNs from that verified work, then prefer LT's main group.
        url = f"{self.base_url}/api/json/workinfo.js?ids={','.join(identifiers)}&callback=LT_workinfo"
        try:
            response = fetch_sync(url, {"User-Agent": self.user_agent, "Accept": "application/javascript"})
            if response is None:
                time.sleep(librarything_api_delay())
                request = urllib.request.Request(url, headers={"User-Agent": self.user_agent})
                with urllib.request.urlopen(request, timeout=8) as page:
                    text = page.read().decode("utf-8")
            else:
                text = response.text
            match = re.search(r"(?:^|\n)LT_workinfo\((\{.*\})\);?\s*$", text, re.S)
            if not match:
                self.failure_status = "parse_error"
                return None, ""
            payload = json.loads(match.group(1))
            candidates=[]
            for requested in identifiers:
                item = payload.get(requested)
                if not isinstance(item, dict) or not item.get("work"):
                    continue
                work = str(item["work"])
                if (item.get("type") != "isbn" or not isbn_matches(requested, [item.get("id", "")])
                        or not work.isdigit() or int(work) <= 0
                        or self._normalize_work_url(str(item.get("link", ""))) != f"{self.base_url}/work/{work}"):
                    self.failure_status = "identity_mismatch"
                    continue
                score = valid_rating(item.get("rating"), 10)
                if score is None:
                    self.failure_status = "parse_error"
                    continue
                candidates.append((requested, work, score, item))
            if not candidates:
                return None, ""
            # Catalog ISBN lists can contain an erroneous cross-work link. A
            # single popular namesake must not beat the work supported by many
            # independently numbered editions. ISBN-10/13 pairs were already
            # collapsed above, so each vote represents one distinct ISBN.
            support={work:sum(entry[1]==work for entry in candidates) for _,work,_,_ in candidates}
            clean, work, score, item=max(candidates,key=lambda entry:support[entry[1]])
            self._cached_rating = score / 2 if score > 0 else None
            self.text_review_count = count_number(item.get("reviews"))
            self.rating_count = None
            self._cached_review_count = self.text_review_count
            self.book_isbn = clean
            author = self._expected_author
            self.book_author = author[0] if isinstance(author, list) and author else author or None
            self._rating_loaded = True
            self.failure_status = None
            transport = active_transport()
            if transport:
                transport.diagnostics[self.name] = {"method":"workinfo_api", "isbn":clean,
                    "work_id":work, "reported_scale":10, "metadata_source":"verified_isbn",
                    "isbn_support":support[work], "candidate_works":len(support)}
            return f"{self.base_url}/work/{work}", self._expected_title or clean
        except FetchFailure as exc:
            self.failure_status = exc.status
        except (ValueError, TypeError, OSError):
            self.failure_status = "parse_error"
        return None, ""

    def verified_work_record(self, isbn, title, authors):
        """Read a work linked by an independently verified original-edition ISBN."""
        self.expected_identity(title, authors)
        url, name = self._work_info(isbn)
        if url and self._cached_rating is not None:
            return self.result_record(isbn, url, name, self._cached_rating, self._cached_review_count)
        return None

    def result_record(self, query, url, title, rating, count):
        record = super().result_record(query, url, title, rating, count)
        # LibraryThing aggregates editions as a work even for an ISBN lookup.
        record.comparison_scope = "work"
        record.edition_note = "ISBN이 연결된 작품 전체 평가" if self._rating_loaded and self.book_isbn else "작품 전체 평가"
        return record

    def _fetch_with_scraper(
        self,
        url: str,
        referer: str | None = None,
        is_xhr: bool = False,
    ) -> tuple[str, str]:
        """cloudscraper로 페이지 가져오기"""
        headers: dict[str, str] = {}
        if referer:
            headers["Referer"] = referer
        if is_xhr:
            headers["X-Requested-With"] = "XMLHttpRequest"

        if self._site_blocked:
            raise FetchFailure("blocked")
        try:
            shared = fetch_sync(url, {"User-Agent": self.user_agent, **headers})
        except FetchFailure as exc:
            self._site_blocked = exc.status == "blocked"
            raise
        if shared is not None:
            return shared.text, shared.url
        response = self._scraper.get(
            url, timeout=8, allow_redirects=True, headers=headers or None,
        )
        response.raise_for_status()
        if self._is_cloudflare_challenge(response.text):
            # Repeating an identical challenge request only adds latency.
            raise RuntimeError("LibraryThing challenge page detected")
        return response.text, response.url

    def _is_cloudflare_challenge(self, html: str) -> bool:
        """Cloudflare 챌린지 페이지 여부 확인"""
        lowered = html.lower()
        return (
            "just a moment" in lowered
            or "performing security verification" in lowered
            or "cf-challenge" in lowered
            or "/cdn-cgi/challenge-platform" in lowered
        )

    def _fetch_search_results(self, url: str) -> str | None:
        """검색 결과 페이지 HTML 가져오기"""
        try:
            html, _ = self._fetch_with_scraper(url)
            return html
        except Exception:
            return None

    def is_identifier(self, query: str) -> bool:
        """ISBN 형식인지 확인"""
        return is_isbn(query)

    def search_by_identifier(self, identifier: str) -> tuple[str | None, str]:
        """ISBN으로 직접 작품 페이지 접근"""
        result = self._work_info(identifier)
        if result[0]:
            return result
        clean = identifier.replace("-", "").replace(" ", "")
        url = f"{self.base_url}/isbn/{clean}"

        try:
            html, final_url = self._fetch_with_scraper(url)
            if "/work/" not in str(final_url):
                return None, ""
            
            title, rating, review_count = self._parse_work_page(html)
            if title and self.verify_detail(BeautifulSoup(html, "html.parser"), title, identifier):
                self._rating_loaded = True
                self._cached_rating = rating
                self._cached_review_count = review_count
                return str(final_url), title
        except Exception:
            pass
        return self._search_via_fallback(identifier)

    def search_by_keyword(self, keyword: str) -> tuple[str | None, str]:
        """제목으로 검색"""
        if self._preferred_isbn:
            result = self._work_info(self._preferred_isbn)
            if result[0]:
                return result
        encoded = urllib.parse.quote(keyword)
        
        # 방법 1: /title/ 직접 접근
        title_url = f"{self.base_url}/title/{encoded}"
        try:
            html, final_url = self._fetch_with_scraper(title_url)
            if "/work/" in str(final_url):
                title, rating, review_count = self._parse_work_page(html)
                if title and self._is_title_match(keyword, title) and self.verify_detail(BeautifulSoup(html, "html.parser"), title, keyword):
                    self._rating_loaded = True
                    self._cached_rating = rating
                    self._cached_review_count = review_count
                    return str(final_url), title
        except Exception:
            pass

        # 방법 2: 검색 페이지 시도 (term 파라미터 사용)
        return self._search_via_search_page(keyword)

    def _get_input_value(self, soup: BeautifulSoup, name: str, default: str = "") -> str:
        """검색 페이지 hidden input 값 추출"""
        input_tag = soup.select_one(f'input[name="{name}"]')
        if input_tag and input_tag.get("value") is not None:
            return str(input_tag.get("value"))
        return default

    def _fetch_ajax_search_results(
        self, keyword: str, search_html: str | None, referer: str
    ) -> str | None:
        """ajax_newsearch.php를 호출해 검색 결과 HTML 조각 반환"""
        if not search_html:
            return None

        try:
            soup = BeautifulSoup(search_html, "html.parser")
            params = {
                "search": keyword,
                "searchtype": "newwork_titles",
                "page": "1",
                "sortchoice": self._get_input_value(soup, "sortchoice", "0"),
                "optionidpotential": self._get_input_value(soup, "optionidpotential", "0"),
                "optionidreal": self._get_input_value(soup, "optionidreal", "0"),
                "randomnumber": str(random.randint(1000, 9999)),
            }
            combinewith = self._get_input_value(soup, "combinewith", "")
            if combinewith:
                params["combinewith"] = combinewith

            ajax_url = f"{self.base_url}/ajax_newsearch.php?{urllib.parse.urlencode(params)}"
            payload_text, _ = self._fetch_with_scraper(
                ajax_url,
                referer=referer,
                is_xhr=True,
            )
            payload = json.loads(payload_text)
            encoded_html = payload.get("text", "")
            if not encoded_html:
                return None
            return base64.b64decode(encoded_html).decode("utf-8", errors="replace")
        except Exception:
            return None

    def _extract_rating_from_search_link(self, link: Tag) -> tuple[float | None, int]:
        """검색 결과 row에서 평점/리뷰 수 추출"""
        container = link.find_parent("tr")
        if container is None:
            container = link.parent
        text = container.get_text(" ", strip=True) if container else ""

        rating = None
        review_count = 0

        rating_match = re.search(r'(\d+(?:\.\d+)?)\s*stars?', text, re.IGNORECASE)
        if rating_match:
            try:
                rating = float(rating_match.group(1))
            except Exception:
                pass

        review_match = re.search(r'([\d,]+)\s*reviews?', text, re.IGNORECASE)
        if review_match:
            review_count = int(review_match.group(1).replace(",", ""))

        return rating, review_count

    def _select_best_link(self, links: list[Tag], query: str) -> Tag | None:
        """Find a matching work; a written review count cannot rank voters."""
        if not links:
            return None

        matched = [
            link for link in links
            if self._is_title_match(query, link.get_text(strip=True))
        ]
        return next(iter(matched), None)

    def _search_via_search_page(self, keyword: str) -> tuple[str | None, str]:
        """검색 페이지를 통한 검색 및 폴백"""
        if self._site_blocked:
            return self._search_via_fallback(keyword)
        encoded = urllib.parse.quote(keyword)
        search_url = f"{self.base_url}/search.php?search={encoded}&searchtype=newwork_titles&sortchoice=0"
        
        html = self._fetch_search_results(search_url)
        link = self._find_link_in_html(html, keyword)
        if not link:
            ajax_html = self._fetch_ajax_search_results(keyword, html, search_url)
            link = self._find_link_in_html(ajax_html, keyword)

        # 결과가 없으면 부제로 재시도
        if not link:
            primary = keyword.split(":")[0].strip()
            if primary != keyword:
                self.logger.debug(f"주제목으로 재시도: {primary}")
                encoded_primary = urllib.parse.quote(primary)
                search_url = f"{self.base_url}/search.php?search={encoded_primary}&searchtype=newwork_titles&sortchoice=0"
                html = self._fetch_search_results(search_url)
                link = self._find_link_in_html(html, primary)
                if not link:
                    ajax_html = self._fetch_ajax_search_results(primary, html, search_url)
                    link = self._find_link_in_html(ajax_html, primary)

        if link:
            href = link.get("href", "")
            if not href.startswith("http"):
                href = f"{self.base_url}{href}"
            title = link.get_text(strip=True) or keyword
            rating, review_count = self._extract_rating_from_search_link(link)
            # Search-row values are not a verified detail-page aggregate.
            self._selected_title = title
            return href, title

        # Cloudflare 등으로 직접 크롤링이 막히는 환경(Railway)에서 검색 엔진 결과 URL로 우회
        return self._search_via_fallback(keyword)

    def _normalize_work_url(self, raw_url: str) -> str | None:
        """검색엔진 결과 URL에서 LibraryThing work URL만 추출/정규화"""
        url = raw_url.strip()
        if not url:
            return None

        if url.startswith("//"):
            url = f"https:{url}"

        parsed = urllib.parse.urlparse(url)
        if "duckduckgo.com" in parsed.netloc:
            redirected = urllib.parse.parse_qs(parsed.query).get("uddg", [""])[0]
            if redirected:
                url = urllib.parse.unquote(redirected)

        if url.startswith("/"):
            url = f"{self.base_url}{url}"

        if urllib.parse.urlparse(url).hostname not in {"librarything.com", "www.librarything.com"}:
            return None
        work_id_match = re.search(r"/work/\d+", url)
        if not work_id_match:
            return None
        return f"{self.base_url}{work_id_match.group(0)}"

    def _search_via_fallback(self, keyword: str) -> tuple[str | None, str]:
        """검색엔진 우회 (Brave → DuckDuckGo 순서)"""
        brave_result = self._search_via_brave(keyword)
        if brave_result[0]:
            return brave_result

        self.logger.debug("Brave fallback failed, trying DuckDuckGo", keyword=keyword)
        return self._search_via_duckduckgo(keyword)

    def _search_via_brave(self, keyword: str) -> tuple[str | None, str]:
        """Brave Search API로 LibraryThing work URL 우회 검색"""
        api_key = os.getenv("BRAVE_SEARCH_API_KEY")
        if not api_key:
            return None, ""

        queries = [
            f'site:librarything.com/work "{keyword}"',
            f"site:librarything.com/work {keyword}",
        ]

        for query in queries:
            params = urllib.parse.urlencode({"q": query, "count": 5})
            url = f"https://api.search.brave.com/res/v1/web/search?{params}"
            req = urllib.request.Request(url)
            req.add_header("X-Subscription-Token", api_key)
            req.add_header("Accept", "application/json")
            req.add_header("User-Agent", self.user_agent)

            payload: dict | None = None
            for attempt in range(2):
                try:
                    shared = fetch_sync(url, dict(req.header_items()))
                    if shared is not None:
                        payload = json.loads(shared.text)
                    else:
                        with urllib.request.urlopen(req, timeout=10) as resp:
                            payload = json.loads(resp.read().decode("utf-8"))
                    break
                except urllib.error.HTTPError as e:
                    if e.code == 429 and attempt < 1:
                        time.sleep(1.0)
                        continue
                    self.logger.debug(
                        "Brave request failed",
                        query=query,
                        status=e.code,
                    )
                    break
                except Exception as e:
                    self.logger.debug(
                        "Brave request failed",
                        query=query,
                        error=str(e),
                    )
                    break

            if not payload:
                continue

            results = payload.get("web", {}).get("results", [])
            for item in results:
                work_url = self._normalize_work_url(str(item.get("url", "")))
                if not work_url:
                    continue

                title = str(item.get("title", "")).replace(" | LibraryThing", "").strip()
                if not title or not self._is_title_match(keyword, title):
                    continue
                self._selected_title = title
                return work_url, title

        return None, ""

    def _search_via_duckduckgo(self, keyword: str) -> tuple[str | None, str]:
        """DuckDuckGo HTML 검색으로 LibraryThing work URL 우회 검색"""
        query = f'site:librarything.com/work "{keyword}"'
        url = f"https://duckduckgo.com/html/?{urllib.parse.urlencode({'q': query})}"

        try:
            req = urllib.request.Request(url)
            req.add_header("User-Agent", self.user_agent)
            shared = fetch_sync(url, {"User-Agent": self.user_agent})
            if shared is not None:
                html = shared.text
            else:
                with urllib.request.urlopen(req, timeout=10) as resp:
                    html = resp.read().decode("utf-8", errors="replace")
        except Exception as e:
            self.logger.debug("DuckDuckGo request failed", error=str(e))
            return None, ""

        soup = BeautifulSoup(html, "html.parser")
        for link in soup.select("a.result__a, h2 a"):
            work_url = self._normalize_work_url(str(link.get("href", "")))
            if not work_url:
                continue

            title = link.get_text(" ", strip=True).replace(" | LibraryThing", "").strip()
            if not title or not self._is_title_match(keyword, title):
                continue
            self._selected_title = title
            return work_url, title

        return None, ""

    def _find_link_in_html(self, html: str | None, query: str) -> Tag | None:
        """HTML에서 작품 링크 찾기"""
        if not html:
            return None
        soup = BeautifulSoup(html, "html.parser")

        raw_links = soup.select(
            'p.item a[href*="/work/"], td.worktitle a[href*="/work/"], a[href*="/work/"][data-workid]'
        )
        deduped: list[Tag] = []
        seen_work_ids: set[str] = set()

        for link in raw_links:
            href = str(link.get("href", ""))
            if not href:
                continue
            if any(suffix in href for suffix in ("/members", "/reviews", "/editions")):
                continue

            # 이미지 링크면 같은 row의 제목 링크로 교체
            if not link.get_text(strip=True):
                row = link.find_parent("tr")
                if row:
                    title_link = row.select_one('p.item a[href*="/work/"]')
                    if title_link and title_link.get_text(strip=True):
                        link = title_link
                        href = str(link.get("href", ""))

            work_id_match = re.search(r"/work/\d+", href)
            dedupe_key = work_id_match.group(0) if work_id_match else href
            if dedupe_key in seen_work_ids:
                continue
            seen_work_ids.add(dedupe_key)
            deduped.append(link)

        return self._select_best_link(deduped, query)

    def _is_title_match(self, query: str, result_title: str) -> bool:
        return bool(title_score(query, re.split(r"\s+by\s+", result_title, flags=re.I)[0]))

    def _parse_work_page(self, html: str) -> tuple[str, float | None, int]:
        soup = BeautifulSoup(html, "html.parser")
        heading = soup.select_one("h1")
        title = heading.get_text(" ", strip=True) if heading else ""
        node = book_node(soup, title) or {}
        aggregate = node.get("aggregateRating", {})
        rating = valid_rating(aggregate.get("ratingValue"), 5, aggregate.get("bestRating"))
        self.rating_count = count_number(aggregate.get("ratingCount"))
        self.text_review_count = count_number(aggregate.get("reviewCount"))
        # Current header scoreboard: do not scan prices or member-review text.
        header = heading.find_parent(class_="pagecard") if heading else None
        scoreboard = header.select_one(".lt_scoreboard") if header else None
        if scoreboard:
            widget = scoreboard.select_one(".scoreboard_item .rating[title]")
            if widget:
                match = re.search(r"\((\d+(?:\.\d+)?)\)", widget.parent.get_text(" ", strip=True))
                if match:
                    rating = valid_rating(match.group(1), 5)
            for item in scoreboard.select(".scoreboard_item"):
                match = re.fullmatch(r"\s*([\d,]+)\s+Reviews?\s*", item.get_text(" ", strip=True), re.I)
                if match:
                    self.text_review_count = count_number(match.group(1))
        stats = soup.select_one('[itemprop="aggregateRating"], #bookstats, #bookrating, #ratingstats, .bookstats')
        if stats:
            score = stats.select_one('[itemprop="ratingValue"]')
            if score:
                rating = valid_rating(score.get("content") or score.get_text(strip=True), 5)
            elif rating is None:
                match = re.search(r"(?:average rating|avg\.? rating)\s*[:(]?\s*(\d+(?:\.\d+)?)", stats.get_text(" ", strip=True), re.I)
                rating = valid_rating(match.group(1), 5) if match else None
            count = stats.select_one('[itemprop="ratingCount"]')
            if count:
                self.rating_count = count_number(count.get("content") or count.get_text(strip=True))
        reviews = soup.select_one('a[href$="/reviews"]')
        if reviews and re.search(r"reviews?", reviews.get_text(), re.I):
            match = re.search(r"([\d,]+)\s*reviews?", reviews.get_text(), re.I)
            if match:
                self.text_review_count = count_number(match.group(1))
        return title, rating, self.rating_count if self.rating_count is not None else self.text_review_count or 0

    async def get_rating(self, url: str) -> tuple[float | None, int]:
        """평점 반환 (캐시 사용)"""
        if self._rating_loaded or self._cached_rating is not None:
            self.logger.rating_complete(
                self._cached_rating, self._cached_review_count, method="cloudscraper",
                rating_scale=self.rating_scale
            )
            return self._cached_rating, self._cached_review_count

        try:
            html, _ = self._fetch_with_scraper(url)
            title, rating, review_count = self._parse_work_page(html)
            expected = self._expected_title or getattr(self, "_selected_title", None)
            if not self.verify_detail(BeautifulSoup(html, "html.parser"), title, expected):
                return None, 0
            self._rating_loaded = True
            self.logger.rating_complete(rating, review_count, method="cloudscraper", rating_scale=self.rating_scale)
            return rating, review_count
        except Exception:
            self.logger.rating_complete(None, 0, method="cloudscraper", rating_scale=self.rating_scale)
            return None, 0
