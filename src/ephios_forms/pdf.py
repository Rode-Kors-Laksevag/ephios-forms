from datetime import datetime, time
from xml.sax.saxutils import escape

from django.http import HttpResponseForbidden
from django.utils import formats
from django.utils.timezone import get_default_timezone
from django.utils.translation import gettext as _
from reportlab.lib.units import cm
from reportlab.platypus import Paragraph as ReportLabParagraph
from reportlab.platypus import Spacer, Table

from ephios.core.pdf import BasePDFExporter

from ephios_forms import formbricks
from ephios_forms.builder import (
    FormbricksView,
    can_manage,
    list_answers,
    open_form,
    owns_answer,
    questions,
    readable,
    relay,
)


def Paragraph(value, *args, **kwargs):
    """Safely escape user-supplied text before handing it to ReportLab's XML-parsing Paragraph."""
    return ReportLabParagraph(escape(str(value)), *args, **kwargs)


def text(value, dated=False):
    """An answer as the response list's download writes it, a date as the site writes dates."""
    if isinstance(value, dict):
        return "; ".join(f"{row}: {text(picked)}" for row, picked in value.items())
    if dated and isinstance(value, str):
        # A date asked without its year is saved as --MM-DD and read in the leap year 2024.
        yearless = value.startswith("--")
        # Working hours are saved with their end after a slash: 2026-11-20T18:00/21:30.
        start, __, end = value.partition("/")
        try:
            moment = datetime.fromisoformat(f"2024{start[1:]}" if yearless else start)
            end = end and f"–{formats.time_format(time.fromisoformat(end))}"
        except ValueError:
            return value  # an answer in another shape is written as saved
        day = formats.date_format(moment, "MONTH_DAY_FORMAT" if yearless else "SHORT_DATE_FORMAT")
        return f"{day} {formats.time_format(moment)}{end}" if "T" in value else day
    return ", ".join(map(str, value)) if isinstance(value, list) else str(value)


class ResponseExporter(BasePDFExporter):
    def __init__(self, form, answers):
        self.form, self.answers = form, answers
        super().__init__(title=form.get("title") or _("Form"))

    def get_story(self):
        story = [Paragraph(self.title, self.style["Heading1"])]
        labels = {item["id"]: item.get("label", "") for item in questions(self.form)}
        dates = {item["id"] for item in questions(self.form) if item.get("type") == "date"}
        tz = get_default_timezone()
        for answer in self.answers:
            record = readable(answer, self.form)
            sent = datetime.fromisoformat(answer["createdAt"]).astimezone(tz)
            data = [[_("Person"), Paragraph(record["user"])]] if record["user"] else []
            data.append([
                _("Date"),
                f"{formats.date_format(sent, 'SHORT_DATE_FORMAT')} {formats.time_format(sent)}",
            ])
            # A question since removed from the form keeps the label saved with the answer.
            saved = record.get("labels", {})
            data += [
                [
                    Paragraph(labels.get(key) or saved.get(key) or key),
                    Paragraph(text(value, key in dates)),
                ]
                for key, value in record["answers"].items()
            ]
            # splitInRow lets an answer longer than a page run on to the next.
            table = Table(data, colWidths=[6 * cm, self.content_width - 6 * cm], splitInRow=1)
            table.setStyle([("VALIGN", (0, 0), (-1, -1), "TOP")])
            story.extend((Spacer(height=1 * cm, width=19 * cm), table))
        return story


class ResponsePDFView(FormbricksView):
    """One response or all of a form's: editors any, members a response of their own."""

    def get(self, request, response_id=None, survey_id=None):
        allowed = can_manage(request.user)
        if response_id:
            saved = formbricks.api("GET", f"/api/v3/responses/{formbricks.checked(response_id)}")
            if not saved.ok:
                return relay(saved)
            answers = [saved.json()["data"]]
            survey_id = answers[0]["surveyId"]
            allowed = allowed or owns_answer(request.user, answers[0])
        form = open_form(survey_id, include_closed=True) if allowed else None
        if form is None:
            return HttpResponseForbidden()
        if not response_id:
            answers = list_answers({"surveyId": survey_id})
        return ResponseExporter(form, answers).get_pdf()
