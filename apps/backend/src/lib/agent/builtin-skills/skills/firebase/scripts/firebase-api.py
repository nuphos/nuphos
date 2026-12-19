"""Project-scoped Firebase REST helper using the selected Nuphos GCP binding."""
import argparse
import json
import os
from pathlib import Path
import re
import sys
from urllib.error import HTTPError, URLError
from urllib.parse import quote, unquote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

ALLOWED_HOSTS = frozenset({
    "firebase.googleapis.com",
    "firebasehosting.googleapis.com",
    "firestore.googleapis.com",
    "identitytoolkit.googleapis.com",
    "firebaseremoteconfig.googleapis.com",
    "firebasedatabase.googleapis.com",
    "firebasestorage.googleapis.com",
    "firebaserules.googleapis.com",
    "firebaseappcheck.googleapis.com",
    "fcm.googleapis.com",
})

ALLOWED_METHODS = ("GET", "POST", "PATCH", "PUT", "DELETE")
RESERVED_HEADERS = frozenset(
    {"authorization", "host", "x-goog-user-project", "x-http-method-override"}
)
PROJECT_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
ENCODED_TRAVERSAL_RE = re.compile(r"%(?:2e|2f|5c)", re.IGNORECASE)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def validate_project_id(project_id):
    if not PROJECT_ID_RE.fullmatch(project_id) or ".." in project_id:
        raise ValueError("Invalid project_id")


def validate_host(host):
    normalized = host.strip().lower()
    if normalized not in ALLOWED_HOSTS:
        raise ValueError(
            "Host {!r} is not in the Firebase API allowlist".format(host)
        )
    return normalized


def validate_path(path, project_id):
    validate_project_id(project_id)
    if not path.startswith("/"):
        raise ValueError("Path must start with '/'")
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F or ch.isspace() for ch in path):
        raise ValueError("Path contains whitespace or control characters")
    if "?" in path or "#" in path or "\\" in path:
        raise ValueError("Pass query parameters with --query; path cannot contain ?, # or \\")
    if ENCODED_TRAVERSAL_RE.search(path):
        raise ValueError("Path contains disallowed percent-encoded separators or dots")

    decoded = unquote(unquote(path))
    for candidate in (path, decoded):
        if any(seg in (".", "..") for seg in candidate.split("/")):
            raise ValueError("Path traversal segments are not allowed")
        if ":setiampolicy" in candidate.lower():
            raise ValueError("IAM policy mutations (:setIamPolicy) are not allowed")

    pattern = re.compile(
        r"^/(?:admin/)?(?:v1|v1beta|v1beta1|v1beta2|v2)/projects/"
        + re.escape(project_id)
        + r"(?:(?:/|:).*)?$"
    )
    if not pattern.fullmatch(path):
        raise ValueError(
            "Path must stay scoped under /<version>/projects/{}".format(project_id)
        )
    return path


def parse_query(items):
    pairs = []
    for item in items or []:
        if "=" not in item:
            raise ValueError("Query parameter must use KEY=VALUE format")
        key, value = item.split("=", 1)
        if not key:
            raise ValueError("Query parameter key cannot be empty")
        pairs.append((key, value))
    return pairs


def parse_headers(items):
    headers = {}
    for item in items or []:
        if ":" not in item:
            raise ValueError("Header must use NAME:VALUE format")
        name, value = item.split(":", 1)
        name = name.strip()
        value = value.strip()
        if not name or any(c in name or c in value for c in ("\r", "\n")):
            raise ValueError("Invalid header")
        if name.lower() in RESERVED_HEADERS:
            raise ValueError("Header {!r} is managed by the helper".format(name))
        headers[name] = value
    return headers


def load_body(data, data_file, method):
    if data is not None and data_file is not None:
        raise ValueError("Use only one of --data or --data-file")
    if data is None and data_file is None:
        return None
    if method == "GET":
        raise ValueError("GET requests cannot include a request body")
    if data is not None:
        return data.encode("utf-8")
    if data_file == "-":
        return sys.stdin.buffer.read()
    return Path(data_file).read_bytes()


def send_request(url, method, headers, body=None):
    req = Request(url, data=body, headers=headers, method=method)
    with build_opener(NoRedirect).open(req, timeout=30) as response:
        raw = response.read()
        etag = response.headers.get("ETag")
        return response.status, etag, raw


def redact(text, secrets):
    result = text
    for secret in secrets:
        if secret:
            result = result.replace(secret, "[REDACTED]")
    return result


def read_nuphos_token():
    credential_dir = os.environ.get("OPENAB_CREDENTIALS_DIR")
    if credential_dir:
        token_path = Path(credential_dir) / "NUPHOS_TOKEN"
        token = token_path.read_text().strip() if token_path.exists() else ""
    else:
        token = os.environ.get("NUPHOS_TOKEN", "").strip()
    if not token:
        raise ValueError("Nuphos session credential is unavailable")
    return token


def fetch_gcp_credentials(team_id, project_id, service_account_id, nuphos_token):
    base = os.environ.get("NUPHOS_BACKEND_URL", "").rstrip("/")
    if not base:
        raise ValueError("NUPHOS_BACKEND_URL is not set")
    parts = urlsplit(base)
    if parts.scheme not in ("http", "https") or parts.username or parts.password:
        raise ValueError("Invalid Nuphos backend URL")
    cred_path = "/teams/{}/gcp-projects/{}/credentials".format(
        quote(team_id, safe=""), quote(project_id, safe="")
    )
    cred_url = base + cred_path + "?" + urlencode({"serviceAccountId": service_account_id})
    _, _, raw = send_request(
        cred_url,
        "GET",
        {"Authorization": "Bearer " + nuphos_token, "Accept": "application/json"},
    )
    credentials = json.loads(raw.decode("utf-8"))
    if credentials.get("projectId") != project_id:
        raise ValueError("Credential project mismatch")
    if not credentials.get("accessToken"):
        raise ValueError("GCP access token missing from credentials response")
    return credentials


def build_parser():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("team_id")
    parser.add_argument("project_id")
    parser.add_argument("service_account_id")
    parser.add_argument("host", help="Allowlisted Firebase API hostname")
    parser.add_argument("path", help="Project-scoped REST path starting with /")
    parser.add_argument("--method", default="GET", choices=ALLOWED_METHODS)
    parser.add_argument("--query", action="append", default=[], help="KEY=VALUE query parameter")
    parser.add_argument("--header", action="append", default=[], help="NAME:VALUE request header")
    parser.add_argument("--data", help="Inline request body (UTF-8 / JSON)")
    parser.add_argument("--data-file", help="Path to request body file (or '-' for stdin)")
    parser.add_argument(
        "--confirm",
        action="store_true",
        help="Required to execute POST, PATCH, PUT, or DELETE requests",
    )
    return parser


def main(argv=None):
    args = build_parser().parse_args(argv)
    host = validate_host(args.host)
    path = validate_path(args.path, args.project_id)
    query_pairs = parse_query(args.query)
    extra_headers = parse_headers(args.header)
    body = load_body(args.data, args.data_file, args.method)

    url = "https://{}{}".format(host, path)
    if query_pairs:
        url += "?" + urlencode(query_pairs)

    if args.method != "GET" and not args.confirm:
        print("DRY RUN - nothing was changed.")
        print("Would {} {}".format(args.method, url))
        if body is not None:
            text = body.decode("utf-8", errors="replace")
            try:
                parsed = json.loads(text)
                keys = sorted(parsed.keys()) if isinstance(parsed, dict) else []
                key_note = ", top-level keys: {}".format(", ".join(keys)) if keys else ""
                preview = json.dumps(parsed, separators=(",", ":"))
            except json.JSONDecodeError:
                key_note = ""
                preview = text
            if len(preview) > 1024:
                preview = preview[:1024] + "...(truncated)"
            print("Body ({} bytes{}): {}".format(len(body), key_note, preview))
        print("Re-run with --confirm after the user confirms this change.")
        return 3

    nuphos_token = read_nuphos_token()
    secrets = [nuphos_token]
    try:
        credentials = fetch_gcp_credentials(
            args.team_id, args.project_id, args.service_account_id, nuphos_token
        )
        access_token = credentials["accessToken"]
        secrets.append(access_token)

        headers = {
            "Authorization": "Bearer " + access_token,
            "Accept": "application/json",
            "X-Goog-User-Project": args.project_id,
        }
        if body is not None and not any(k.lower() == "content-type" for k in extra_headers):
            headers["Content-Type"] = "application/json"
        headers.update(extra_headers)

        _, etag, raw = send_request(url, args.method, headers, body)
        if etag:
            print("ETag: {}".format(etag), file=sys.stderr)
        if raw:
            text = raw.decode("utf-8", errors="replace")
            try:
                parsed = json.loads(text)
                print(json.dumps(parsed, indent=2))
            except json.JSONDecodeError:
                print(text)
        return 0
    except HTTPError as error:
        detail = ""
        try:
            detail = error.read(2048).decode("utf-8", errors="replace").strip()
        except OSError:
            detail = ""
        detail = redact(detail, secrets)
        msg = "Request failed (HTTP {}).".format(error.code)
        if error.code == 403:
            msg += " Stop; do not retry with another identity or automatically change IAM."
        if detail:
            msg += "\n" + detail
        print(msg, file=sys.stderr)
        return 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except ValueError as error:
        print("Invalid request: {}".format(error), file=sys.stderr)
        sys.exit(2)
    except (KeyError, OSError, URLError):
        print("Firebase API call failed; check setup and connectivity. No credentials printed.", file=sys.stderr)
        sys.exit(1)
