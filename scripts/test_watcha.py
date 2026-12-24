import asyncio
import json
import unittest
from unittest.mock import patch

from crawlers.aladin import AladinCrawler, public_edition
from crawlers.watcha import WatchaCrawler
from rating_service.services.catalog_ratings import ratings


def search(*rows):
    return "".join(f'<a href="/ko/contents/{code}" title="{title}">{title} {year} · {author} 책</a>'
                   for code, title, year, author in rows)


def detail(code, title, author, **fields):
    payload = {"@type": "Book", "url": f"https://pedia.watcha.com/ko/contents/{code}",
               "name": title, "author": [{"name": author}], **fields}
    return '<script type="application/ld+json">' + json.dumps(payload) + '</script>'


class WatchaTests(unittest.TestCase):
    def test_author_and_year_disambiguate_multiple_entries(self):
        source = WatchaCrawler()
        source.expected_identity("데미안", "헤르만 헤세")
        source.edition_year = "2000"
        page = search(("bFirst", "데미안", 2018, "헤르만 헤세"),
                      ("bOther", "데미안", 2000, "다른 사람"),
                      ("bRight", "데미안", 2000, "헤르만 헤세"))
        with patch.object(source, "_fetch_html", return_value=page):
            self.assertEqual(source.search_by_keyword("데미안")[0], "https://pedia.watcha.com/ko/contents/bRight")
            source.edition_year = "1999"
            self.assertIsNone(source.search_by_keyword("데미안")[0])
            self.assertEqual(source.failure_status, "identity_mismatch")

    def test_title_only_rejects_namesakes_and_other_media(self):
        source = WatchaCrawler()
        page = search(("b1", "같은 제목", 2020, "김서재"), ("b2", "같은 제목", 2021, "이서재"))
        with patch.object(source, "_fetch_html", return_value=page):
            self.assertIsNone(source.search_by_keyword("같은 제목")[0])
            self.assertEqual(source.failure_status, "identity_mismatch")
        with patch.object(source, "_fetch_html", return_value=page.replace("/contents/b", "/contents/m")):
            self.assertIsNone(source.search_by_keyword("같은 제목")[0])

    def test_double_check_author_isbn_and_url(self):
        for record in [detail("b2", "책", "김서재"), detail("b1", "책", "이서재"),
                       detail("b1", "책", "김서재", isbn="9788937460449"), detail("b1", "책 2", "김서재")]:
            source = WatchaCrawler()
            source._preferred_isbn = "9791173329104"
            source.expected_identity("책", "김서재")
            with patch.object(source, "_fetch_html", side_effect=[search(("b1", "책", 2026, "김서재")), record]):
                url, _ = source.search_by_keyword("책")
                self.assertIsNone(asyncio.run(source.get_rating(url))[0])
                self.assertEqual(source.failure_status, "identity_mismatch")

    def test_score_and_count_are_independent(self):
        # Synthetic boundary cases. No external calls.
        for aggregate, expected in [
            ({}, (None, None, "not_provided")),
            ({"ratingCount": 0, "ratingValue": 0}, (None, 0, None)),
            ({"ratingValue": "3.5", "ratingCount": "1,234", "reviewCount": 9}, (3.5, 1234, None)),
            ({"ratingValue": "4.2", "reviewCount": 9}, (4.2, None, None)),
            ({"ratingValue": 7, "ratingCount": 8}, (None, 8, "parse_error")),
        ]:
            source = WatchaCrawler()
            record = detail("b1", "제목", "김서재", aggregateRating=aggregate)
            with patch.object(source, "_fetch_html", side_effect=[search(("b1", "제목", 2026, "김서재")), record]):
                url, _ = source.search_by_keyword("제목")
                rating, _ = asyncio.run(source.get_rating(url))
                self.assertEqual((rating, source.rating_count, source.failure_status), expected)

    def test_automatic_title_search_with_no_catalogue(self):
        import rating_service.services.catalog_ratings as service
        page = search(("bTest", "명상의 쓸모", 2026, "코틀랜드 달님 외 1명"))
        with patch.object(service, "resolve_work_identity", return_value=None), \
                patch.object(WatchaCrawler, "_fetch_html", side_effect=[page, detail("bTest", "명상의 쓸모", "코틀랜드 달")]) as fetch:
            result = asyncio.run(ratings("명상의 쓸모"))
        self.assertIn("/ko/search?query=", fetch.call_args_list[0].args[0])
        self.assertEqual(result["statuses"]["watcha"], "not_provided")
        self.assertEqual(result["ratings"][0]["comparison_scope"], "watcha_entry")
        self.assertIsNone(result["ratings"][0].get("isbn"))

    def test_single_catalogue_credit_does_not_hide_coauthor_on_title_search(self):
        import rating_service.services.catalog_ratings as service
        from crawlers.work_identity import WorkIdentity
        isbn = "9791173329104"
        local = WorkIdentity(author="리처드 데이비드슨", title="명상의 쓸모", isbn=isbn)
        item = {"isbn": isbn, "title": "명상의 쓸모", "author": "리처드 데이비드슨, 코틀랜드 달", "year": "2026"}
        page = search(("bTest", "명상의 쓸모", 2026, "코틀랜드 달님 외 1명"))
        record = detail("bTest", "명상의 쓸모", "코틀랜드 달")
        with patch.object(service, "resolve_work_identity", return_value=local), \
                patch.object(service, "public_edition", return_value=item), \
                patch.object(WatchaCrawler, "_fetch_html", side_effect=[page, record, page, record]):
            found = asyncio.run(ratings("명상의 쓸모"))
            wrong = asyncio.run(ratings("명상의 쓸모", "다른 작가"))
        self.assertEqual(found["statuses"]["watcha"], "not_provided")
        self.assertEqual(found["ratings"][0]["author"], "코틀랜드 달")
        self.assertEqual(wrong["statuses"]["watcha"], "identity_mismatch")

    def test_aladin_homepage_lookup_validates_destination_and_credits(self):
        results = """<div class="ss_book_list">
          <a class="bo3" href="https://example.com/shop/wproduct.aspx?ItemId=9">외부</a>
          <a class="bo3" href="/shop/wproduct.aspx?ItemId=77">상품</a></div>"""
        item = """<meta property="books:isbn" content="9791173329104">
          <meta itemprop="datePublished" content="2026-12-01">
          <li class="Ere_sub2_title">첫저자,공동저자 (지은이), 번역자 (옮긴이)</li>
          <script type="application/ld+json">{"@type":"Book","name":"제목","author":{"name":"첫저자"}}</script>"""
        with patch.object(AladinCrawler, "_fetch_html", side_effect=["<title>알라딘</title>", results, item]) as fetch:
            record = public_edition("9791173329104")
            self.assertEqual(fetch.call_count, 3)
            self.assertEqual(record["author"], "첫저자, 공동저자")
            self.assertEqual(record["year"], "2026")
            self.assertEqual(record["url"], "https://www.aladin.co.kr/shop/wproduct.aspx?ItemId=77")
        with patch.object(AladinCrawler, "_fetch_html", side_effect=["", results, item]):
            self.assertIsNone(public_edition("9788937460449"))
