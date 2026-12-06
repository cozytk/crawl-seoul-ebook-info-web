"""Run with PYTHONPATH=ratings_sources python -m unittest discover -s scripts -p test_catalog_ratings.py."""
import unittest
from models.book import PlatformRating
from crawlers.aladin import parse_public_edition
from rating_service.services.catalog_ratings import original_identity, select_original


class CatalogIdentityTests(unittest.TestCase):
    def test_selected_isbn_is_required(self):
        markup = """<meta property="books:isbn" content="9788936474423"><script type="application/ld+json">
        {"@type":"Book","name":"어둠 속의 희망","author":{"name":"리베카 솔닛, Rebecca Solnit"},
         "publisher":{"name":"창비"},"aggregateRating":{"ratingValue":"9","bestRating":"10","reviewCount":"4"}}
        </script><a href="/original">원제 : Hope in the Dark revised edition (2016년)</a><a href="/review">리뷰(3)</a>"""
        self.assertIsNone(parse_public_edition(markup, "9791186430187"))
        item = parse_public_edition(markup, "9788936474423")
        self.assertEqual(original_identity(item), ("Hope in the Dark", ["Rebecca Solnit"]))
        self.assertIsNone(item["rating_count"])
        self.assertEqual(item["text_review_count"], 3)

    def test_voter_ranking_with_verified_title_and_author(self):
        for title, author in [("Demian", "Hermann Hesse"), ("Hope Without Optimism", "Terry Eagleton"),
                              ("Hope in the Dark", "Rebecca Solnit")]:
            def candidate(name, writer, voters, reviews):
                return PlatformRating("amazon", 4, 5, reviews, "", name, rating_count=voters,
                                      text_review_count=reviews, author=writer)
            small = candidate(title, author, 14, 6000)
            winner = candidate(title, author, 100, 2)
            rows = [candidate(title, "Other Writer", 1000, 0),
                    candidate(title + " Study Guide", author, 10000, 0),
                    candidate(title, author, None, 100000), small, winner]
            self.assertIs(select_original(rows, title, [author]), winner)
