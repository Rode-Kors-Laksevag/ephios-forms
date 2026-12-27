from django.urls import path

from ephios_forms.builder import (
    FileView,
    FormBuilderView,
    ResponsesView,
    ResponseView,
    SurveysView,
    SurveyView,
)
from ephios_forms.pdf import ResponsePDFView
from ephios_forms.views import (
    AnswerDeleteView,
    FormsSettingsView,
    SurveyArchiveView,
    SurveyDeleteView,
)

app_name = "forms"
urlpatterns = [
    path("forms/settings/", FormsSettingsView.as_view(), name="settings"),
    path("forms/builder/", FormBuilderView.as_view(), name="builder"),
    path("forms/builder/surveys/", SurveysView.as_view(), name="builder_surveys"),
    path("forms/builder/surveys/<slug:survey_id>/", SurveyView.as_view(), name="builder_survey"),
    path(
        "forms/builder/surveys/<slug:survey_id>/responses/delete/",
        AnswerDeleteView.as_view(),
        name="builder_responses_delete",
    ),
    path(
        "forms/builder/surveys/<slug:survey_id>/delete/",
        SurveyDeleteView.as_view(),
        name="builder_survey_delete",
    ),
    path(
        "forms/builder/surveys/<slug:survey_id>/archive/",
        SurveyArchiveView.as_view(set_archived=True),
        name="builder_survey_archive",
    ),
    path(
        "forms/builder/surveys/<slug:survey_id>/unarchive/",
        SurveyArchiveView.as_view(),
        name="builder_survey_unarchive",
    ),
    path(
        "forms/builder/surveys/<slug:survey_id>/pdf/",
        ResponsePDFView.as_view(),
        name="builder_survey_pdf",
    ),
    path("forms/builder/files/", FileView.as_view(), name="builder_files"),
    path("forms/builder/responses/", ResponsesView.as_view(), name="builder_responses"),
    path(
        "forms/builder/responses/<slug:response_id>/pdf/",
        ResponsePDFView.as_view(),
        name="builder_response_pdf",
    ),
    path(
        "forms/builder/responses/<slug:response_id>/",
        ResponseView.as_view(),
        name="builder_response",
    ),
]
