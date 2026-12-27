import json
from unittest.mock import Mock, patch

from django.core.exceptions import ValidationError
from django.test import TestCase, override_settings
from django.utils import translation

from ephios.core.models import UserProfile

from ephios_forms.builder import (
    grade,
    list_answers,
    readable,
    record_of,
    summary,
)
from ephios_forms.pdf import ResponseExporter


class BuilderAnswerTests(TestCase):
    def test_a_record_ephios_did_not_sign_is_not_trusted(self):
        forged = {"embeddedData": [{"key": "ephios", "value": json.dumps({"user": "Ola"})}]}
        self.assertIsNone(record_of(forged))

    def test_an_answer_a_visitor_started_and_never_sent_in_is_not_listed(self):
        page = {
            "data": [{"id": "sent", "finished": True}, {"id": "started", "finished": False}],
            "meta": {"nextCursor": None},
        }
        with patch(
            "ephios_forms.builder.formbricks.api", return_value=Mock(json=lambda: page)
        ):
            self.assertEqual([answer["id"] for answer in list_answers()], ["sent"])

    def test_a_public_answer_of_any_shape_is_still_listed(self):
        def day(name):
            return {"id": name, "type": "date", "date": {"year": True, "time": True}}

        options = {"type": "checkbox", "options": ["A", "B"], "correct": [0]}
        for questions, wrong in [
            ([day("start"), {**day("back"), "hours": True}], {"back": "2026-11-12T10:00/late"}),
            (
                [day("start"), {"id": "from", "type": "time"}, {"id": "to", "type": "time"}],
                {
                    "start": "2026-11-12",
                    "from": "10:00",
                    "to": 5,
                },
            ),
            ([day("start"), {"id": "pick", **options}], {"pick": [{"a": 1}]}),
        ]:
            form = {"settings": {"quiz": True}, "sections": [{"questions": questions}]}
            answer = {
                "id": "a1",
                "surveyId": "s1",
                "createdAt": "2026-11-12T05:35:00Z",
                "answers": [{"elementId": "start", "valueDate": "2026-11-12T10:00"}],
                "unresolved": [
                    {"key": key, "rawValue": value, "reason": "valueShapeMismatch"}
                    for key, value in wrong.items()
                ],
            }
            with self.subTest(wrong=wrong):
                row = readable(answer, form, manager=True)
                self.assertIsNone(row["summary"]["hours"])
                self.assertEqual(row["score"]["earned"], 0)

    def test_a_pdf_writes_date_answers_as_the_site_writes_dates(self):
        def day(name, year=True):
            return {"id": name, "type": "date", "date": {"year": year, "time": True}}

        saved = {
            "a": "2026-11-10",
            "b": "2026-11-10T18:05",
            "c": "--02-29T07:30",
            "d": "10-11-2026",
            "e": "2026-11-10T17:30/21:00",
        }
        asked = [day("a"), day("b"), day("c", year=False), day("d"), day("e")]
        answer = {
            "createdAt": "2026-11-12T05:35:00Z",
            "answers": [{"elementId": key, "valueDate": value} for key, value in saved.items()],
        }
        exporter = ResponseExporter({"settings": {}, "sections": [{"questions": asked}]}, [answer])
        with translation.override("nb"):
            rows = exporter.get_story()[-1]._cellvalues[1:]
        self.assertEqual(
            [value.text for _label, value in rows],
            [
                "10.11.2026",
                "10.11.2026 18:05",
                "29. februar 07:30",
                "10-11-2026",
                "10.11.2026 17:30–21:00",
            ],
        )

    def test_a_pdf_escapes_xml_characters_safely(self):
        form = {
            "title": "A & B <Report>",
            "settings": {},
            "sections": [{"questions": [{"id": "q1", "label": "Details <1 & 2>", "type": "short"}]}],
        }
        answer = {
            "createdAt": "2026-11-12T05:35:00Z",
            "answers": [{"elementId": "q1", "valueText": "<script>alert('x & y')</script>"}],
        }
        exporter = ResponseExporter(form, [answer])
        response = exporter.get_pdf()
        self.assertEqual(response.status_code, 200)

    def test_a_wrong_quiz_answer_lists_every_right_answer(self):
        asked = [
            {"id": "a", "type": "checkbox", "options": ["Kjøl", "Smør", "Dekk"], "correct": [0, 2]},
            {"id": "b", "type": "short", "correctText": ["Trykkbandasje"], "points": 2},
            {"id": "c", "type": "radio", "options": ["112", "113"], "correct": [1], "points": 1},
        ]
        form = {"settings": {}, "sections": [{"questions": asked}]}
        score, feedback = grade(form, {"a": ["Kjøl", "Smør"], "b": "Plaster", "c": "113"})
        self.assertEqual(score, {"earned": 1, "max": 3})
        self.assertEqual(
            [feedback[key].get("answer") for key in "abc"],
            [["Kjøl", "Dekk"], ["Trykkbandasje"], None],
        )


@override_settings(TIME_ZONE="Europe/Oslo")
class AnswerSummaryTests(TestCase):
    def setUp(self):
        self.member = UserProfile(email="kari@example.test", display_name="Kari")
        self.form = {
            "title": "Aksjonsskjema",
            "settings": {},
            "sections": [
                {
                    "questions": [
                        {
                            "id": "back",
                            "label": "Tid tilbake",
                            "type": "date",
                            "date": {"year": True, "time": True},
                        },
                        {
                            "id": "start",
                            "label": "Tid fra",
                            "type": "date",
                            "date": {"year": True, "time": True},
                            "hours": True,
                        },
                        {"id": "note", "type": "paragraph"},
                    ]
                }
            ],
        }

    def test_hours_use_elapsed_time_on_both_clock_change_nights(self):
        for day, expected in [("2026-03-29", 2), ("2026-10-25", 4)]:
            with self.subTest(day=day):
                result = summary(self.form, {"start": f"{day}T01:00/04:00"})
                self.assertEqual(result["hours"], expected)
                self.assertEqual(result["date"], day)

    def test_hours_are_on_the_day_they_start_and_may_end_on_the_day_after(self):
        result = summary(self.form, {"back": "2026-10-19T08:00", "start": "2026-10-20T22:00/00:30"})
        self.assertEqual((result["hours"], result["date"]), (2.5, "2026-10-20"))

    def test_only_a_working_hours_answer_gives_hours_and_impossible_times_are_rejected(self):
        for values in [
            {"start": "2026-10-20T19:00", "back": "2026-10-20T22:00"},
            {"start": "2026-10-20T22:00/22:00"},
            {"start": "2026-10-20T22:00"},
            {"start": "2026-10-20", "back": "2026-10-20T23:00"},
        ]:
            with self.subTest(values=values):
                self.assertIsNone(summary(self.form, values)["hours"])
        for day in ["2026-03-29", "2026-10-25"]:
            with self.subTest(day=day), self.assertRaises(ValidationError):
                summary(self.form, {"start": f"{day}T02:30/04:00"})
