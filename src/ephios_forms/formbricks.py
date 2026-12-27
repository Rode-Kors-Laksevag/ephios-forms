"""Calls to a self-hosted Formbricks instance, which stores, validates and queries forms and answers."""

import os
from urllib.parse import urlparse

import requests
from django.conf import settings
from django.core.exceptions import PermissionDenied

TIMEOUT = 15


def get_formbricks_setting(name: str, default: str = "") -> str:
    """Read a Formbricks setting from Django settings first, falling back to environment variables."""
    value = getattr(settings, name, None)
    if value is not None:
        return value
    return os.environ.get(name, default)


def checked(ident):
    """An id on its way into a Formbricks path: letters and digits only, as Formbricks' own ids are."""
    if not isinstance(ident, str) or not ident.isalnum():
        raise PermissionDenied
    return ident


def api(method, path, headers=None, **kwargs):
    """A Formbricks API call, with ephios' API key unless other headers are given; the response is returned as is."""
    base_url = get_formbricks_setting("FORMBRICKS_URL", "http://formbricks:3000").rstrip("/")
    api_key = get_formbricks_setting("FORMBRICKS_API_KEY")
    return requests.request(
        method,
        f"{base_url}{path}",
        headers={"x-api-key": api_key} if headers is None else headers,
        timeout=TIMEOUT,
        **kwargs,
    )


def client(method, path, **kwargs):
    """A Formbricks client API call over the internal address; with a public address set, Formbricks
    answers these only under that host name."""
    host = urlparse(get_formbricks_setting("FORMBRICKS_PUBLIC_URL")).netloc
    return api(method, path, {"Host": host} if host else {}, **kwargs)
