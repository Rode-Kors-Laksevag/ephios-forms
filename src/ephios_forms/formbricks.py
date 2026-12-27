"""Calls to a self-hosted Formbricks instance, which stores, validates and queries forms and answers."""

from urllib.parse import urlparse

import requests
from django.core.exceptions import PermissionDenied
from dynamic_preferences.registries import global_preferences_registry

TIMEOUT = 15


def checked(ident):
    """An id on its way into a Formbricks path: letters and digits only, as Formbricks' own ids are."""
    if not isinstance(ident, str) or not ident.isalnum():
        raise PermissionDenied
    return ident


def api(method, path, headers=None, **kwargs):
    """A Formbricks API call, with ephios' API key unless other headers are given; the response is returned as is."""
    preferences = global_preferences_registry.manager()
    base_url = preferences["forms__formbricks_url"].rstrip("/")
    api_key = preferences["forms__formbricks_api_key"]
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
    host = urlparse(global_preferences_registry.manager()["forms__formbricks_public_url"]).netloc
    return api(method, path, {"Host": host} if host else {}, **kwargs)
