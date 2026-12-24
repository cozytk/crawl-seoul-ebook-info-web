"""Use only public Korean book search and the selected Book's JSON-LD."""
import re
import unicodedata
from urllib.parse import quote, urlsplit

from bs4 import BeautifulSoup

from .base_http import BaseHttpCrawler
from .utils import book_node, count_number, isbn_matches, valid_rating, author_keys


def _key(value):
    return "".join(c for c in unicodedata.normalize("NFKC", value).casefold() if c.isalnum())


def _same_author(expected, actual):
    # The catalogue may supply both a Korean and a Latin transcription.
    # Never compare a book author to an arbitrary translator in a credit line.
    if not actual or not expected:
        return False
    actual = re.sub(r"님 외 \d+명$", "", actual).strip()
    for name in (expected if isinstance(expected, (list, tuple)) else expected.split(",")):
        name = re.split(r"\s+(?:지음|저자|지은이|글쓴이|저)(?:\s|$)|[/|]", name)[0].strip()
        if (_key(name) and _key(name) == _key(actual)) or author_keys(name) & author_keys(actual):
            return True
        if {_key(name), _key(actual)} == {"우치다다쓰루", "우치다타츠루"}:
            return True
    return False


def _title(value):
    value = re.sub(r"^\s*\[(?:전자책|eBook)\]\s*", "", value, flags=re.I)
    return re.sub(r"\s*[\[(](?:개정판|개정증보판|큰글자책|큰글자도서|벚꽃 에디션)[\])]\s*$", "", value).strip()


class WatchaCrawler(BaseHttpCrawler):
    name = "watcha"
    base_url = "https://pedia.watcha.com"
    rating_scale = 5

    def search_by_keyword(self, keyword):
        title = _title(keyword)
        if not title:
            self.failure_status = "identity_mismatch"
            return None, ""
        html = self._fetch_html(f"{self.base_url}/ko/search?query={quote(title, safe='')}")
        soup = BeautifulSoup(html, "html.parser")
        candidates = {}
        writers = {}
        expected_year = getattr(self, "edition_year", "")
        for link in soup.select('a[href*="/contents/b"]'):
            target = urlsplit(link["href"])
            if target.netloc and target.netloc != "pedia.watcha.com":
                continue
            if not re.fullmatch(r"/ko(?:-KR)?/contents/b[a-zA-Z0-9]+", target.path):
                continue
            text = link.get_text(" ", strip=True)
            match = re.fullmatch(r"(.+?)\s+(\d{4})\s*[·・]\s*(.+?)(?:\s+책)?", text)
            name = link.get("title") or (match[1] if match else "")
            if _key(_title(name)) != _key(title):
                continue
            byline = re.sub(r"님 외 \d+명$", "", match[3]).strip() if match else ""
            # A co-author can be absent from the truncated result credit.
            # The detail page must still contain the requested author.
            abbreviated = match and re.search(r"님 외 \d+명$", match[3])
            if self._expected_author and byline and not abbreviated and not _same_author(self._expected_author, byline):
                continue
            writers[target.path] = byline
            year = match[2] if match else ""
            # Prefer a matching year, then keep Watcha's own relevance order.
            candidates.setdefault(target.path, (bool(expected_year and year == expected_year), name, year))
        if not candidates:
            if not soup.select_one('a[href*="/contents/"]') and not re.search(
                    r"검색 결과가 없|검색결과가 없|검색 결과 없음", soup.get_text(" ", strip=True)):
                self.failure_status = "parse_error"
            elif any(_key(_title(a.get("title", ""))) == _key(title) for a in soup.select('a[href*="/contents/b"]')):
                self.failure_status = "identity_mismatch"
            return None, ""
        if not self._expected_author:
            # With no selected edition, only a unique credited writer may
            # establish a title-level listing. Check that credit again on Book.
            if not all(writers.values()) or len({_key(v) for v in writers.values()}) != 1:
                self.failure_status = "identity_mismatch"
                return None, ""
            self._expected_author = next(iter(writers.values()))
        if expected_year and len(candidates) > 1 and not any(v[0] for v in candidates.values()):
            self.failure_status = "identity_mismatch"
            return None, ""
        path = max(candidates, key=lambda p: candidates[p][0])
        _, self._selected_title, self._selected_year = candidates[path]
        return self.base_url + path, self._selected_title

    async def get_rating(self, url):
        soup = BeautifulSoup(self._fetch_html(url), "html.parser")
        node = book_node(soup, "")
        if not node:
            self.failure_status = "parse_error"
            return None, 0
        title = str(node.get("name") or "")
        authors = node.get("author") or []
        authors = authors if isinstance(authors, list) else [authors]
        names = [a.get("name") if isinstance(a, dict) else a for a in authors]
        writer = next((a for a in names if isinstance(a, str) and _same_author(self._expected_author, a)), None)
        detail_id = urlsplit(node.get("url") or url).path.rstrip("/").split("/")[-1]
        year = str(node.get("datePublished") or "")[:4]
        identifiers = node.get("isbn") or []
        identifiers = identifiers if isinstance(identifiers, list) else [identifiers]
        if (not writer or not title or _key(_title(title)) != _key(_title(self._selected_title))
                or detail_id != url.rsplit("/", 1)[-1]
                or (year and self._selected_year and year != self._selected_year)
                or (identifiers and self._preferred_isbn and not isbn_matches(self._preferred_isbn, identifiers))):
            self.failure_status = "identity_mismatch"
            return None, 0
        self.book_author = writer
        self.book_isbn = self._preferred_isbn if identifiers and self._preferred_isbn else None
        self._selected_year = year or self._selected_year
        aggregate = node.get("aggregateRating") or {}
        if not isinstance(aggregate, dict):
            self.failure_status = "parse_error"
            return None, 0
        self.rating_count = count_number(aggregate.get("ratingCount"))
        self.text_review_count = count_number(aggregate.get("reviewCount"))
        value = aggregate.get("ratingValue")
        score = None if isinstance(value, bool) else valid_rating(value, 5, aggregate.get("bestRating"))
        if self.rating_count == 0:
            score = None
        elif score is None:
            self.failure_status = "parse_error" if value is not None else "not_provided"
        return score, self.rating_count or 0

    def result_record(self, *args):
        result = super().result_record(*args)
        if not result.isbn:
            result.comparison_scope = "watcha_entry"
            year = f" {self._selected_year}년" if self._selected_year else ""
            result.edition_note = f"왓챠피디아{year} 등록 도서 · 제목과 저자 일치 · ISBN 미확인"
        return result
