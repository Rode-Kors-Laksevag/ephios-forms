"""What a save of a form adds to the form's edit history, in the builder's words."""

from django.utils.translation import gettext as _
from django.utils.translation import pgettext

from ephios.modellogging.log import add_log_recorder, update_log
from ephios.modellogging.recorders import (
    DerivedFieldsLogRecorder,
    FixedMessageLogRecorder,
    InstanceActionType,
)

from ephios_forms.models import FormRecord

CHOICE = {"radio", "checkbox", "dropdown"}
GRIDS = {"grid", "checkgrid"}
# The validation rules that compare the answer with nothing.
NO_VALUE = {"isnum", "whole", "email", "url"}


def lowered(label):
    """A builder label as a value inside a line: without its capital, unless it is an abbreviation."""
    return label if label[1:2].isupper() else label[:1].lower() + label[1:]


def form_fields(title, form):
    """The form's own fields under the builder's labels: those a new form's entry lists, then the other settings."""
    s = form.get("settings") or {}
    listed = {
        _("Title"): title,
        _("Description"): form.get("description"),
        pgettext("form setting", "Label"): s.get("label"),
        _("Accepting responses"): bool(s.get("accepting")),
        _("Show in Open forms"): bool(s.get("showInOpenForms", True)),
        _("Public"): bool(s.get("public")),
        _("Record who answered"): bool(s.get("collectName", True)),
        _("Requires approval"): bool(s.get("approval")),
        _("Allow response editing"): bool(s.get("allowEdit")),
        _("Limit to 1 response"): bool(s.get("limitOne")),
        _("Confirmation message"): s.get("confirmation"),
    }
    others = {
        _("Make this a quiz"): bool(s.get("quiz")),
        _("Missed questions"): bool(s.get("showMissed", True)),
        _("Correct answers"): bool(s.get("showCorrect", True)),
        _("Point values"): bool(s.get("showPoints", True)),
        _("Show progress bar"): bool(s.get("progress")),
        _("Shuffle question order"): bool(s.get("shuffle")),
        _("Show link to submit another response"): bool(s.get("another", True)),
        _("Make questions required by default"): bool(s.get("requiredDefault")),
        _("Default quiz point value"): str(s.get("defaultPoints", 1)),
    }
    return listed, others


def action(target, sections):
    """Where an answer or a section leads, in the words of the builder's choices."""
    if target == "submit":
        return lowered(_("Submit form"))
    if target in sections:
        return _("go to section “%s”") % sections[target]
    return lowered(_("Continue to next section"))


def validation_fields(item):
    """The response validation of a question: whether it is on, and its rule while it is."""
    fields = {_("Response validation"): bool(item.get("validate"))}
    if not item.get("validate"):
        return fields
    rule = item.get("validation") or {}
    kind, op = rule.get("kind"), rule.get("op")
    if item.get("type") != "checkbox":
        fields[_("Validation type")] = lowered(
            {
                "number": _("Number"),
                "text": _("Text"),
                "length": _("Length"),
                "regex": _("Regular expression"),
            }.get(kind, "")
        )
    fields[_("Validation rule")] = lowered(
        {
            "gt": _("Greater than"),
            "gte": _("Greater than or equal to"),
            "lt": _("Less than"),
            "lte": _("Less than or equal to"),
            "eq": _("Equal to"),
            "ne": _("Not equal to"),
            "between": _("Between"),
            "notbetween": _("Not between"),
            "isnum": _("Is number"),
            "whole": _("Whole number"),
            "contains": _("Contains"),
            "notcontains": _("Doesn't contain"),
            "email": _("Email"),
            "url": _("URL"),
            "maxlen": _("Maximum character count"),
            "minlen": _("Minimum character count"),
            "rcontains": _("Contains"),
            "rnotcontains": _("Doesn't contain"),
            "matches": _("Matches"),
            "notmatches": _("Doesn't match"),
            "atleast": _("Select at least"),
            "atmost": _("Select at most"),
            "exactly": _("Select exactly"),
        }.get(op, "")
    )
    if op in ("between", "notbetween"):
        fields[_("Lower limit")] = str(rule.get("a") or "")
        fields[_("Upper limit")] = str(rule.get("b") or "")
    elif op not in NO_VALUE:
        value = {
            "number": _("Number"),
            "length": _("Character count"),
            "regex": _("Pattern"),
            "count": _("Number of selections"),
        }.get(kind, _("Text"))
        fields[value] = str(rule.get("a") or "")
    fields[_("Custom error text")] = rule.get("error")
    return fields


def item_fields(item, sections, new=False, answers=()):
    """A question's or a heading's fields under the builder's labels, as far as its type has them.

    A new question lists its options on one line, and not its own text: the first line says that.
    A changed one names where each of ``answers`` leads, which is on to the next section unless set.
    """
    kind = item.get("type")
    if kind == "info":
        return {_("Title"): item.get("label"), _("Description"): item.get("description")}
    options = item.get("options") or []
    fields = {
        _("Question"): None if new else item.get("label"),
        _("Description"): item.get("description") if item.get("showDescription") else None,
        _("Question type"): {
            "short": _("Short answer"),
            "paragraph": _("Paragraph"),
            "radio": pgettext("question type", "Multiple choice"),
            "checkbox": _("Checkboxes"),
            "dropdown": _("Dropdown"),
            "file": _("File upload"),
            "scale": _("Linear scale"),
            "rating": _("Rating"),
            "grid": _("Multiple choice grid"),
            "checkgrid": _("Checkbox grid"),
            "date": _("Date"),
            "time": _("Time"),
        }.get(kind, kind),
    }
    if kind in CHOICE and new:
        fields[_("Answer options")] = ", ".join(options)
    elif kind in CHOICE:
        fields |= {_("Answer option %s") % n: text for n, text in enumerate(options, 1)}
    required = _("Require a response in each row") if kind in GRIDS else _("Required")
    fields[required] = bool(item.get("required"))
    if kind in ("radio", "checkbox"):
        fields[_("Free-text option “Other”")] = bool(item.get("other"))
    if kind in CHOICE:
        fields[_("Shuffle option order")] = bool(item.get("shuffle"))
    if kind in ("radio", "dropdown"):
        jumps = bool(item.get("goToByAnswer"))
        fields[_("Go to section based on answer")] = jumps
        targets = dict(zip(options, item.get("goTo") or [])) if jumps else {}
        fields |= {
            _("Action on “%s”") % text: action(targets.get(text), sections)
            for text in (targets if new else answers)
        }
    if kind in ("short", "paragraph", "checkbox"):
        fields |= validation_fields(item)
    if kind == "file":
        file = item.get("file") or {}
        kinds = {
            "document": _("Document"),
            "presentation": _("Presentation"),
            "spreadsheet": _("Spreadsheet"),
            "pdf": "PDF",
            "image": _("Image"),
            "video": _("Video"),
            "audio": _("Audio"),
        }
        allowed = [lowered(kinds[name]) for name in file.get("kinds") or [] if name in kinds]
        fields[_("Maximum number of files")] = str(file.get("maxFiles", 1))
        fields[_("Maximum file size")] = file.get("maxSize", "10 MB")
        fields[_("Allow only specific file types")] = bool(file.get("restrict"))
        fields[_("Allowed file types")] = (
            ", ".join(allowed) if file.get("restrict") and allowed else _("all file types")
        )
    if kind == "scale":
        scale = item.get("scale") or {}
        fields[_("Scale range")] = f"{scale.get('min', 1)}–{scale.get('max', 5)}"
    if kind == "rating":
        rating = item.get("rating") or {}
        fields[_("Number of levels")] = str(rating.get("levels", 5))
        fields[_("Symbol")] = lowered(
            {"heart": _("Heart"), "thumbs-up": _("Thumbs up")}.get(rating.get("icon"), _("Star"))
        )
    if kind in GRIDS:
        for count, numbered, texts in (
            (_("Number of rows"), _("Row %s"), item.get("rows") or []),
            (_("Number of columns"), _("Column %s"), item.get("cols") or []),
        ):
            fields[count] = str(len(texts))
            fields |= {numbered % n: text for n, text in enumerate(texts, 1)}
        fields[_("Limit to one response per column")] = bool(item.get("oneColumn"))
        fields[_("Shuffle row order")] = bool(item.get("shuffle"))
    if kind == "date":
        date = item.get("date") or {}
        fields[_("Include time")] = bool(date.get("time"))
        fields[_("Include year")] = bool(date.get("year", True))
        fields[_("Working hours")] = bool(item.get("hours"))
    if kind == "time":
        fields[_("Duration")] = bool(item.get("duration"))
    return fields


def section_fields(part, sections, new=False):
    after = part.get("after") or "next"
    return {
        _("Title"): part.get("title"),
        _("Description"): part.get("description"),
        _("After the section"): None if new and after == "next" else action(after, sections),
    }


def parts(form):
    """The form's sections, questions and headings by id, in order: the name of the kind, the part's own name and the part."""
    found, sections = {}, {}
    for n, part in enumerate(form.get("sections") or [], 1):
        sections[part.get("id")] = part.get("title") or _("Section %s") % n
        found[part.get("id")] = (
            pgettext("form section", "Section"),
            sections[part.get("id")],
            part,
        )
        for item in part.get("questions") or []:
            heading = item.get("type") == "info"
            found[item.get("id")] = (
                _("Heading") if heading else _("Question"),
                item.get("label") or (_("Untitled title") if heading else _("Untitled question")),
                item,
            )
    found.pop(None, None)
    return found, sections


def item_keys(form, leading=()):
    """The ids of the questions and headings in order, the sections named in ``leading`` first and in that order."""
    sections = sorted(
        form.get("sections") or [],
        key=lambda part: (
            leading.index(part.get("id")) if part.get("id") in leading else len(leading)
        ),
    )
    return [item.get("id") for part in sections for item in part.get("questions") or []]


def moved(aligned, after, before):
    """The keys that changed their place among the keys both orders hold, and their number with it.

    ``aligned`` is the earlier order ``before`` with what moved along with something else in its new place.
    """
    was = list(dict.fromkeys(key for key in aligned if key in after))
    now = list(dict.fromkeys(key for key in after if key in aligned))
    found = []
    for place, key in enumerate(now):
        if was[place] != key:
            # The one in the way went down if the next one belongs here. Of two that swapped, this one came up
            # unless it kept its number.
            swapped = now[place + 1] == was[place]
            kept = before.index(key) == after.index(key)
            mover = was[place] if was[place + 1] == key and (kept or not swapped) else key
            found.append(mover)
            was.remove(mover)
            was.insert(now.index(mover), mover)
    return [key for key in found if before.index(key) != after.index(key)]


def changes(before, after):
    """The fields whose value differs, each with both values; an empty one reads as not set."""

    def shown(value):
        return _("not set") if value in (None, "") else value

    return [
        (label, shown(before.get(label)), shown(after.get(label)))
        for label in {**after, **before}
        if (before.get(label) or None) != (after.get(label) or None)
    ]


def entries(title, form, old_title="", old=None):
    """What a save writes to the history: per entry its action, its part unless it is the form itself, and its fields.

    A form without an earlier state is new. A part is the line that names it under stock's sentence, as a label
    and a name. A field is its label, its value before and its value now.
    """
    written = []
    # Worded as stock words what was added to or removed from a list: "Question added: …".
    added, changed, removed = _("added"), _("changed"), _("removed")
    listed, others = form_fields(title, form)
    if old is None:
        fields = [
            (label, None, value)
            for label, value in listed.items()
            if value not in (None, "")
        ]
        written.append((InstanceActionType.CREATE, None, fields))
    else:
        listed_before, others_before = form_fields(old_title, old)
        if fields := changes({**listed_before, **others_before}, {**listed, **others}):
            written.append((InstanceActionType.CHANGE, None, fields))
    before, __ = parts(old or {})
    after, sections = parts(form)

    def described(key, part, new=False):
        if key in sections:
            return section_fields(part, sections, new)
        # The options of both states, so that a new answer's and a removed one's default is no change.
        answers = [
            text
            for found in (after, before)
            if key in found
            for text in found[key][2].get("options") or []
        ]
        return item_fields(part, sections, new, answers)

    for key, (kind, name, part) in after.items():
        if key not in before:
            fields = [
                (label, None, value)
                for label, value in described(key, part, new=True).items()
                if value not in (None, "", False)
            ]
            # A new form's section without a title or a description is the form's own top.
            if fields or old is not None or key not in sections:
                written.append((InstanceActionType.CHANGE, (f"{kind} {added}", name), fields))
        elif fields := changes(described(key, before[key][2]), described(key, part)):
            written.append((InstanceActionType.CHANGE, (f"{kind} {changed}", name), fields))
    for key, (kind, name, __) in before.items():
        if key not in after:
            written.append((InstanceActionType.CHANGE, (f"{kind} {removed}", name), []))
    if old is not None:
        now = [part.get("id") for part in form.get("sections") or []]
        was = [part.get("id") for part in old.get("sections") or []]
        fields = [
            (
                _("%(kind)s “%(name)s”") % {"kind": after[key][0], "name": after[key][1]},
                # Read with the arrow the history puts between them: "position 3 → 2".
                _("position %s") % (places_before.index(key) + 1),
                str(places.index(key) + 1),
            )
            for places_before, places, aligned in (
                (was, now, was),
                # A section that moved takes its questions along: they changed no place of their own.
                (item_keys(old), item_keys(form), item_keys(old, now)),
            )
            for key in moved(aligned, places, places_before)
            if key in after
        ]
        if fields:
            written.append((InstanceActionType.CHANGE, None, fields))
    return written


class PartLogRecorder(FixedMessageLogRecorder):
    """What an entry is about, as its first line: stock's sentence names the form alone."""

    key = "000"


class FieldLogRecorder(DerivedFieldsLogRecorder):
    """One field of a part, numbered to keep its place: the database sorts the keys of an entry."""

    def __init__(self, label, number):
        super().__init__(lambda part: {label: part.fields[label]})
        self.number = number

    @property
    def key(self):
        return f"{self.number:03}"


def write(record, written):
    """Logs the entries in the form's edit history; the first one reads first."""
    # The history shows the newest entry on top.
    for action_type, line, fields in reversed(written):
        # A copy of the row per entry: stock keeps one entry for each object it logs.
        part = FormRecord(pk=record.pk, title=record.title)
        part.fields = {label: before for label, before, __ in fields}
        if line:
            add_log_recorder(part, PartLogRecorder(*line))
        for number, (label, __, ___) in enumerate(fields, 1):
            add_log_recorder(part, FieldLogRecorder(label, number))
        part.fields = {label: now for label, __, now in fields}
        update_log(part, action_type)
