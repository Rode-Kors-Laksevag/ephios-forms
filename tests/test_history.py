from unittest.mock import Mock, patch

from django.test import TestCase
from django.urls import reverse
from dynamic_preferences.registries import global_preferences_registry
from guardian.shortcuts import assign_perm

from ephios.core.models import UserProfile
from ephios.modellogging.models import LogEntry

from ephios_forms.models import FormRecord

FOOD = {
    "id": "q1",
    "type": "radio",
    "label": "Did you get food?",
    "options": ["Yes", "No"],
    "required": True,
}
SETTINGS = {
    "label": "Action form",
    "accepting": True,
    "showInOpenForms": True,
    "public": False,
    "collectName": True,
    "approval": True,
    "allowEdit": False,
    "limitOne": False,
    "progress": False,
    "shuffle": True,
    "confirmation": "Thank you! Your response has been recorded.",
    "another": True,
    "requiredDefault": True,
}


def form(*sections, **more):
    """A form as the builder saves it: its sections are lists of questions, or whole sections."""
    return {
        "description": "",
        "settings": SETTINGS,
        "sections": [
            part if isinstance(part, dict) else {"id": f"p{n}", "questions": part}
            for n, part in enumerate(sections, 1)
        ],
        **more,
    }


class FormHistoryTests(TestCase):
    def setUp(self):
        global_preferences_registry.manager()["forms__formbricks_workspace_id"] = "workspace"
        self.manager = UserProfile.objects.create(email="m@example.test", display_name="Manager")
        for permission in ("forms_plugin.manage_forms", "modellogging.view_logentry"):
            assign_perm(permission, self.manager)
        self.client.force_login(self.manager)

    def save(self, saved, name="Action form", new=False):
        answer = Mock(ok=True, status_code=200, content=b"{}", json=lambda: {"data": {"id": "s1"}})
        send, url = self.client.patch, reverse("forms:builder_survey", args=["s1"])
        if new:
            send, url = self.client.post, reverse("forms:builder_surveys")
        with patch("ephios_forms.builder.formbricks.api", return_value=answer):
            send(
                url, {"name": name, "metadata": {"ephios": saved}}, content_type="application/json"
            )

    def said(self):
        """The entries of the last request as the history lists them: action and lines."""
        newest = LogEntry.objects.first()
        return [
            (
                entry.action_type,
                [
                    (line["label"], line.get("old_value"), line["value"])
                    for record in entry.records
                    for line in (
                        record.change_statements()
                        if entry.action_type == "change"
                        else record.value_statements()
                    )
                ],
            )
            for entry in LogEntry.objects.filter(request_id=newest.request_id)
        ]

    def changed(self, before, after):
        """What a save of one question says, the question as it was and as it is."""
        self.save(form([{"id": "q1", "label": "Asked", **before}]), new=True)
        self.save(form([{"id": "q1", "label": "Asked", **after}]))
        ((action, lines),) = self.said()
        self.assertEqual((action, lines[0]), ("change", ("Question changed", None, "Asked")))
        return lines[1:]

    def test_a_new_form_lists_the_chosen_fields_and_each_question_by_itself(self):
        self.save(form([FOOD]), new=True)
        self.assertEqual(
            self.said(),
            [
                (
                    "create",
                    [
                        ("Title", None, "Action form"),
                        ("Label", None, "Action form"),
                        ("Accepting responses", None, "yes"),
                        ("Show in Open forms", None, "yes"),
                        ("Public", None, "no"),
                        ("Record who answered", None, "yes"),
                        ("Requires approval", None, "yes"),
                        ("Allow response editing", None, "no"),
                        ("Limit to 1 response", None, "no"),
                        ("Confirmation message", None, SETTINGS["confirmation"]),
                    ],
                ),
                (
                    "change",
                    [
                        ("Question added", None, "Did you get food?"),
                        ("Question type", None, "Multiple choice"),
                        ("Answer options", None, "Yes, No"),
                        ("Required", None, "yes"),
                    ],
                ),
            ],
        )
        record = FormRecord.objects.get(survey="s1")
        page = self.client.get(
            reverse("core:log"), {"object_type": "formrecord", "object_id": record.pk}
        )
        self.assertContains(page, "Form Action form was created.")
        self.assertContains(page, "Form Action form was changed.")
        self.assertContains(page, "Question added:")

    def test_a_change_lists_only_what_changed_whatever_setting_it_is(self):
        self.save(form([FOOD]), new=True)
        settings = {
            **SETTINGS,
            "accepting": False,
            "public": True,
            "approval": False,
            "progress": True,
            "confirmation": "Your response is in.",
        }
        self.save({**form([FOOD]), "settings": settings, "description": "After each action"})
        self.assertEqual(
            self.said(),
            [
                (
                    "change",
                    [
                        ("Description", "not set", "After each action"),
                        ("Accepting responses", "yes", "no"),
                        ("Public", "no", "yes"),
                        ("Requires approval", "yes", "no"),
                        ("Confirmation message", SETTINGS["confirmation"], "Your response is in."),
                        ("Show progress bar", "no", "yes"),
                    ],
                )
            ],
        )
        self.save({**form([FOOD]), "settings": settings, "description": "After each action"})
        self.assertEqual(len(self.said()), 1)

    def test_headings_and_sections_are_added_changed_and_deleted_by_name(self):
        heading = {"id": "h1", "type": "info", "label": "Transport", "description": "How?"}
        car = {"id": "p2", "title": "Private car", "description": "If you drove.", "questions": []}
        self.save(form([FOOD]), new=True)
        self.save(form([FOOD, heading], car))
        self.assertEqual(
            self.said(),
            [
                (
                    "change",
                    [
                        ("Heading added", None, "Transport"),
                        ("Title", None, "Transport"),
                        ("Description", None, "How?"),
                    ],
                ),
                (
                    "change",
                    [
                        ("Section added", None, "Private car"),
                        ("Title", None, "Private car"),
                        ("Description", None, "If you drove."),
                    ],
                ),
            ],
        )
        self.save(
            form(
                [FOOD, {**heading, "label": "Travel", "description": "How did you travel?"}],
                {**car, "title": "Use of private car", "description": ""},
            )
        )
        self.assertEqual(
            self.said(),
            [
                (
                    "change",
                    [
                        ("Heading changed", None, "Travel"),
                        ("Title", "Transport", "Travel"),
                        ("Description", "How?", "How did you travel?"),
                    ],
                ),
                (
                    "change",
                    [
                        ("Section changed", None, "Use of private car"),
                        ("Title", "Private car", "Use of private car"),
                        ("Description", "If you drove.", "not set"),
                    ],
                ),
            ],
        )
        self.save(form([]))
        self.assertEqual(
            self.said(),
            [
                ("change", [("Question removed", None, "Did you get food?")]),
                ("change", [("Heading removed", None, "Travel")]),
                ("change", [("Section removed", None, "Use of private car")]),
            ],
        )
        # A question that goes does not read as the form going.
        page = self.client.get(reverse("core:log"))
        self.assertContains(page, "Question removed:")
        self.assertNotContains(page, "Form Action form was deleted.")

    def test_a_move_is_a_change_of_position_and_a_section_takes_its_questions_along(self):
        first = {"id": "p1", "title": "First", "questions": [FOOD, {"id": "q2", "label": "Why?"}]}
        car = {"id": "p2", "title": "Private car", "questions": [{"id": "q3", "label": "Km?"}]}
        last = {"id": "p3", "title": "Last", "questions": []}
        self.save(form(first, last, car), new=True)
        self.save(form(first, car, last))
        self.assertEqual(self.said(), [("change", [("Section “Private car”", "position 3", "2")])])
        self.save(form({**first, "questions": first["questions"][::-1]}, car, last))
        self.assertEqual(self.said()[0][1], [("Question “Why?”", "position 2", "1")])
        # Of three turned around, the two at the ends moved; the middle one kept its number.
        why, when = {"id": "q2", "label": "Why?"}, {"id": "q4", "label": "When?"}
        self.save(form({**first, "questions": [why, when, FOOD]}, car, last))
        self.save(form({**first, "questions": [FOOD, when, why]}, car, last))
        self.assertEqual(
            self.said()[0][1],
            [
                ("Question “Did you get food?”", "position 3", "1"),
                ("Question “Why?”", "position 1", "3"),
            ],
        )

    def test_archiving_restoring_and_deleting_each_get_an_entry_of_their_own(self):
        self.save(form([FOOD]), new=True)
        record = FormRecord.objects.get(survey="s1")

        def api(method, path, **kwargs):
            survey = {"workspaceId": "workspace", "name": "Action form"}
            return Mock(ok=True, json=lambda: {"data": [] if "responses" in path else survey})

        with patch("ephios_forms.views.formbricks.api", side_effect=api):
            self.client.post(reverse("forms:builder_survey_archive", args=["s1"]))
            self.assertEqual(self.said(), [("change", [("Archived", "no", "yes")])])
            self.client.post(reverse("forms:builder_survey_unarchive", args=["s1"]))
            self.assertEqual(self.said(), [("change", [("Archived", "yes", "no")])])
        self.save({**form([FOOD]), "settings": {**SETTINGS, "accepting": False}})
        self.assertEqual(self.said(), [("change", [("Accepting responses", "yes", "no")])])
        with patch("ephios_forms.views.formbricks.api", side_effect=api):
            self.client.post(reverse("forms:builder_survey_delete", args=["s1"]))
        self.assertFalse(FormRecord.objects.exists())
        self.assertEqual(self.said(), [("delete", [])])
        self.assertEqual(LogEntry.objects.first().data["__str__"], "Action form")
        page = self.client.get(
            reverse("core:log"), {"object_type": "formrecord", "object_id": record.pk}
        )
        self.assertContains(page, "was deleted.")
        self.assertContains(page, "Archived:")

    def test_a_short_answers_validation_names_its_type_rule_and_values(self):
        rule = {"kind": "number", "op": "gte", "a": "0", "b": "", "error": "Zero or more."}
        self.assertEqual(
            self.changed(
                {"type": "short"}, {"type": "short", "validate": True, "validation": rule}
            ),
            [
                ("Response validation", "no", "yes"),
                ("Validation type", "not set", "number"),
                ("Validation rule", "not set", "greater than or equal to"),
                ("Number", "not set", "0"),
                ("Custom error text", "not set", "Zero or more."),
            ],
        )

    def test_a_rule_without_a_value_gets_no_value_line_and_a_range_gets_both_limits(self):
        lines = self.changed(
            {
                "type": "short",
                "validate": True,
                "validation": {"kind": "text", "op": "url", "a": "left over", "error": ""},
            },
            {
                "type": "short",
                "validate": True,
                "validation": {"kind": "number", "op": "between", "a": "1", "b": "10"},
            },
        )
        self.assertEqual(
            lines,
            [
                ("Validation type", "text", "number"),
                ("Validation rule", "URL", "between"),
                ("Lower limit", "not set", "1"),
                ("Upper limit", "not set", "10"),
            ],
        )

    def test_choices_name_each_option_the_other_option_and_where_an_answer_leads(self):
        food = {"id": "p2", "title": "Food", "questions": []}
        self.save(form([FOOD], food), new=True)
        self.save(
            form(
                [
                    {
                        **FOOD,
                        "options": ["Yes", "No", "Don't know"],
                        "other": True,
                        "shuffle": True,
                        "goToByAnswer": True,
                        "goTo": ["p2", "submit"],
                    }
                ],
                {**food, "after": "submit"},
            )
        )
        # What an answer or a section led to before reads as the builder's default, also for a new option.
        self.assertEqual(
            self.said()[1][1][1:],
            [("After the section", "continue to next section", "submit form")],
        )
        self.assertEqual(
            self.said()[0][1][1:],
            [
                ("Answer option 3", "not set", "Don't know"),
                ("Free-text option “Other”", "no", "yes"),
                ("Shuffle option order", "no", "yes"),
                ("Go to section based on answer", "no", "yes"),
                ("Action on “Yes”", "continue to next section", "go to section “Food”"),
                ("Action on “No”", "continue to next section", "submit form"),
            ],
        )

    def test_each_other_type_names_its_own_settings(self):
        for kind, before, after, lines in [
            (
                "checkbox",
                {"validate": True, "validation": {"kind": "count", "op": "atleast", "a": "2"}},
                {"validate": True, "validation": {"kind": "count", "op": "exactly", "a": "3"}},
                [
                    ("Validation rule", "select at least", "select exactly"),
                    ("Number of selections", "2", "3"),
                ],
            ),
            (
                "file",
                {"file": {"maxFiles": 1, "maxSize": "1 MB"}},
                {
                    "file": {
                        "maxFiles": 5,
                        "maxSize": "10 MB",
                        "restrict": True,
                        "kinds": ["pdf", "image"],
                    }
                },
                [
                    ("Maximum number of files", "1", "5"),
                    ("Maximum file size", "1 MB", "10 MB"),
                    ("Allow only specific file types", "no", "yes"),
                    ("Allowed file types", "all file types", "PDF, image"),
                ],
            ),
            (
                "scale",
                {"scale": {"min": 1, "max": 5}},
                {"scale": {"min": 1, "max": 10}},
                [("Scale range", "1–5", "1–10")],
            ),
            (
                "rating",
                {"rating": {"levels": 5, "icon": "star"}},
                {"rating": {"levels": 10, "icon": "heart"}},
                [("Number of levels", "5", "10"), ("Symbol", "star", "heart")],
            ),
            (
                "grid",
                {"rows": ["A", "B"], "cols": ["1"]},
                {
                    "rows": ["A", "B", "Transport"],
                    "cols": ["1"],
                    "required": True,
                    "oneColumn": True,
                    "shuffle": True,
                },
                [
                    ("Require a response in each row", "no", "yes"),
                    ("Number of rows", "2", "3"),
                    ("Row 3", "not set", "Transport"),
                    ("Limit to one response per column", "no", "yes"),
                    ("Shuffle row order", "no", "yes"),
                ],
            ),
            (
                "date",
                {"date": {"year": False, "time": False}},
                {"date": {"year": True, "time": True}, "hours": True},
                [
                    ("Include time", "no", "yes"),
                    ("Include year", "no", "yes"),
                    ("Working hours", "no", "yes"),
                ],
            ),
        ]:
            with self.subTest(kind=kind):
                LogEntry.objects.all().delete()
                FormRecord.objects.all().delete()
                self.assertEqual(
                    self.changed({"type": kind, **before}, {"type": kind, **after}), lines
                )
