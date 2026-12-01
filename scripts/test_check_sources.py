"""Offline regression checks for scripts/check_sources.py."""
import contextlib
import datetime
import gzip
import io
import os
import re
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import check_sources

WORKFLOW_PATH = Path(__file__).resolve().parent.parent / ".github" / "workflows" / "check-sources.yml"


def extract_workflow_step_run(workflow_text: str, step_id: str) -> str:
    """Extract the literal block scalar `run: |` for a workflow step by id."""
    lines = workflow_text.splitlines()
    in_step = False
    run_indent = None
    body = []
    for line in lines:
        if re.match(rf"^\s*id:\s*{re.escape(step_id)}\s*$", line):
            in_step = True
            continue
        if not in_step:
            continue
        if run_indent is None:
            if re.match(r"^\s*-\s+name:", line):
                break
            m = re.match(r"^(\s*)run:\s*\|\s*$", line)
            if m:
                run_indent = len(m.group(1)) + 2
            continue
        if line.strip() == "":
            body.append("")
            continue
        indent = len(line) - len(line.lstrip(" "))
        if indent < run_indent:
            break
        body.append(line[run_indent:])
    if not body:
        raise AssertionError(f"Could not extract run block for step id '{step_id}'")
    return "\n".join(body) + "\n"


def camp(cid, url="https://example.org/camps"):
    return {"id": cid, "source": {"url": url}}


def run_cli(camps, fetch_map, cache_dir, *args, today="2026-11-28"):
    data = {"camps": camps}
    calls = []

    def fake_fetch(url):
        calls.append(url)
        val = fetch_map[url]
        if isinstance(val, Exception):
            raise val
        return val

    class FakeDate(datetime.date):
        @classmethod
        def today(cls):
            return cls.fromisoformat(today)

    out = io.StringIO()
    err = io.StringIO()
    with patch.object(check_sources, "load_camps", return_value=data), \
         patch.object(check_sources, "fetch", side_effect=fake_fetch), \
         patch.object(check_sources, "CACHE_DIR", cache_dir), \
         patch.object(check_sources.datetime, "date", FakeDate), \
         patch.object(sys, "argv", ["check_sources.py", *args]), \
         contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        try:
            check_sources.main()
            status = 0
        except SystemExit as exc:
            status = exc.code
    return status, out.getvalue(), err.getvalue(), calls


class SourceCheckerTests(unittest.TestCase):
    def test_shared_url_fetched_once_and_saved_for_every_camp(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache_dir = Path(tmp)
            # Pre-seed baseline only for camp-a, not camp-b
            prior = cache_dir / "2026-06-11"
            prior.mkdir()
            (prior / "camp-a.html.gz").write_bytes(gzip.compress(b"<p>Summer 2026</p>"))

            url = "https://example.org/shared/"
            camps = [camp("camp-a", url), camp("camp-b", url)]
            fetches = {url: (b"<div>  Summer 2026 </div>", "text/html")}

            status, out, _, calls = run_cli(camps, fetches, cache_dir)
            self.assertEqual(status, 0)
            self.assertEqual(calls, [url])
            self.assertIn("SAME     camp-a", out)
            self.assertIn("NEW      camp-b", out)
            self.assertTrue((cache_dir / "2026-11-28" / "camp-a.html.gz").exists())
            self.assertTrue((cache_dir / "2026-11-28" / "camp-b.html.gz").exists())

            # Subset run on camp-b the next day finds camp-b's own baseline
            status2, out2, _, calls2 = run_cli(
                camps, fetches, cache_dir, "--ids", "camp-b", today="2026-11-29"
            )
            self.assertEqual(status2, 0)
            self.assertEqual(calls2, [url])
            self.assertIn("SAME     camp-b", out2)
            self.assertNotIn("camp-a", out2)

    def test_distinct_trailing_slash_urls_are_not_merged(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache_dir = Path(tmp)
            u1 = "https://example.org/camps"
            u2 = "https://example.org/camps/"
            camps = [camp("a", u1), camp("b", u2)]
            fetches = {
                u1: (b"<p>No slash</p>", "text/html"),
                u2: (b"<p>With slash</p>", "text/html"),
            }
            status, out, _, calls = run_cli(camps, fetches, cache_dir)
            self.assertEqual(status, 0)
            self.assertEqual(calls, [u1, u2])
            self.assertIn("NEW      a", out)
            self.assertIn("NEW      b", out)

    def test_pdf_retains_exact_bytes_and_diffs_by_sha256(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache_dir = Path(tmp)
            pdf_v1 = b"%PDF-1.4\n\x00\xff\xfe<binary-tag>stream-v1\n%%EOF"
            pdf_v2 = b"%PDF-1.4\n\x00\xff\xfe<binary-tag>stream-v2\n%%EOF"
            url = "https://example.org/brochure.pdf"
            camps = [camp("pdf-camp", url)]

            status1, out1, _, _ = run_cli(camps, {url: (pdf_v1, "application/pdf")}, cache_dir, today="2026-11-28")
            self.assertEqual(status1, 0)
            self.assertIn("NEW      pdf-camp", out1)
            saved = cache_dir / "2026-11-28" / "pdf-camp.pdf.gz"
            self.assertTrue(saved.exists())
            self.assertEqual(gzip.decompress(saved.read_bytes()), pdf_v1)

            status2, out2, _, _ = run_cli(camps, {url: (pdf_v1, "application/pdf")}, cache_dir, today="2026-11-29")
            self.assertEqual(status2, 0)
            self.assertIn("SAME     pdf-camp", out2)
            self.assertIn("pdf sha256 vs 2026-11-28", out2)

            status3, out3, _, _ = run_cli(camps, {url: (pdf_v2, "application/pdf")}, cache_dir, today="2026-11-30")
            self.assertEqual(status3, 0)
            self.assertIn("CHANGED  pdf-camp", out3)
            self.assertIn("pdf sha256 vs 2026-11-29", out3)

    def test_pdf_migrates_cleanly_from_legacy_html_gz_snapshot(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache_dir = Path(tmp)
            prior = cache_dir / "2026-06-11"
            prior.mkdir()
            (prior / "pdf-camp.html.gz").write_bytes(gzip.compress(b"%PDF-1.4 garbled"))

            url = "https://example.org/brochure.pdf"
            pdf_bytes = b"%PDF-1.4\n\x80\x81real-bytes"
            status, out, _, _ = run_cli([camp("pdf-camp", url)], {url: (pdf_bytes, "application/pdf")}, cache_dir)
            self.assertEqual(status, 0)
            self.assertIn("CHANGED  pdf-camp", out)
            self.assertIn("migrated from legacy html snapshot", out)
            self.assertTrue((cache_dir / "2026-11-28" / "pdf-camp.pdf.gz").exists())

    def test_same_day_rerun_compares_prior_date_and_preserves_evidence(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache_dir = Path(tmp)
            prior = cache_dir / "2026-06-11"
            prior.mkdir()
            (prior / "camp-a.html.gz").write_bytes(gzip.compress(b"<p>Old 2026</p>"))

            url = "https://example.org/camp-a"
            camps = [camp("camp-a", url)]

            # First run today sees change vs 2026-06-11
            s1, out1, _, _ = run_cli(camps, {url: (b"<p>Updated v1</p>", "text/html")}, cache_dir, today="2026-11-28")
            self.assertEqual(s1, 0)
            self.assertIn("CHANGED  camp-a", out1)
            self.assertIn("(vs 2026-06-11)", out1)

            # Second run today with different bytes still compares vs 2026-06-11
            # AND preserves the first same-day snapshot instead of clobbering it
            s2, out2, _, _ = run_cli(camps, {url: (b"<p>Updated v2</p>", "text/html")}, cache_dir, today="2026-11-28")
            self.assertEqual(s2, 0)
            self.assertIn("CHANGED  camp-a", out2)
            self.assertIn("(vs 2026-06-11)", out2)

            day_dir = cache_dir / "2026-11-28"
            files = sorted(p.name for p in day_dir.glob("camp-a*.html.gz"))
            self.assertEqual(len(files), 2)
            self.assertEqual(gzip.decompress((day_dir / "camp-a.html.gz").read_bytes()), b"<p>Updated v1</p>")
            rerun_file = [f for f in files if ".run-" in f][0]
            self.assertEqual(gzip.decompress((day_dir / rerun_file).read_bytes()), b"<p>Updated v2</p>")

            # Opt-in --compare-latest compares against the latest same-day rerun (v2)
            s3, out3, _, _ = run_cli(
                camps, {url: (b"<p>Updated v2</p>", "text/html")}, cache_dir,
                "--compare-latest", today="2026-11-28"
            )
            self.assertEqual(s3, 0)
            self.assertIn("SAME     camp-a", out3)
            self.assertIn("(vs 2026-11-28)", out3)

            # Next day compares against yesterday's latest rerun (v2), not v1
            s4, out4, _, _ = run_cli(
                camps, {url: (b"<p>Updated v2</p>", "text/html")}, cache_dir,
                today="2026-11-29"
            )
            self.assertEqual(s4, 0)
            self.assertIn("SAME     camp-a", out4)
            self.assertIn("(vs 2026-11-28)", out4)

    def test_shared_url_error_fetches_once_and_reports_every_camp(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache_dir = Path(tmp)
            url = "https://example.org/broken"
            ok_url = "https://example.org/ok"
            camps = [camp("a", url), camp("b", url), camp("c", ok_url)]
            fetches = {url: RuntimeError("HTTP 503"), ok_url: (b"<p>OK</p>", "text/html")}
            status, out, _, calls = run_cli(camps, fetches, cache_dir)
            self.assertEqual(status, 0)
            self.assertEqual(calls, [url, ok_url])
            self.assertIn("ERROR    a", out)
            self.assertIn("ERROR    b", out)
            self.assertIn("(shared url)", out)

    def test_unknown_ids_warn_without_creating_empty_cache_dir(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache_dir = Path(tmp)
            status, out, err, calls = run_cli([camp("a")], {}, cache_dir, "--ids", "missing-id")
            self.assertEqual(status, 0)
            self.assertEqual(calls, [])
            self.assertIn("unknown camp id", err)
            self.assertFalse((cache_dir / "2026-11-28").exists())

    def test_same_day_reversion_records_latest_observation_and_keeps_evidence(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache_dir = Path(tmp)
            day_dir = cache_dir / "2026-11-28"
            t10 = datetime.datetime(2026, 11, 28, 10, 0, 0, tzinfo=datetime.timezone.utc)
            t11 = datetime.datetime(2026, 11, 28, 11, 0, 0, tzinfo=datetime.timezone.utc)
            t12 = datetime.datetime(2026, 11, 28, 12, 0, 0, tzinfo=datetime.timezone.utc)
            t1205 = datetime.datetime(2026, 11, 28, 12, 5, 0, tzinfo=datetime.timezone.utc)

            p1 = check_sources.save_snapshot(day_dir, "camp-a", b"<p>original</p>", False, now=t10)
            p2 = check_sources.save_snapshot(day_dir, "camp-a", b"<p>changed</p>", False, now=t11)
            p3 = check_sources.save_snapshot(day_dir, "camp-a", b"<p>original</p>", False, now=t12)
            p4 = check_sources.save_snapshot(day_dir, "camp-a", b"<p>original</p>", False, now=t1205)

            # Reversion writes a new observation after 11:00; repeat at 12:05 is a no-op
            self.assertNotEqual(p3, p1)
            self.assertEqual(p4, p3)
            self.assertEqual(len(list(day_dir.glob("camp-a*.html.gz"))), 3)
            self.assertEqual(gzip.decompress(p1.read_bytes()), b"<p>original</p>")
            self.assertEqual(gzip.decompress(p2.read_bytes()), b"<p>changed</p>")
            self.assertEqual(gzip.decompress(p3.read_bytes()), b"<p>original</p>")

            latest = check_sources.latest_cached("camp-a", cache_dir=cache_dir)
            self.assertEqual(latest, p3)

            # Both --compare-latest and next-day runs compare against reverted original (SAME)
            url = "https://example.org/camp-a"
            camps = [camp("camp-a", url)]
            s_latest, out_latest, _, _ = run_cli(
                camps, {url: (b"<p>original</p>", "text/html")}, cache_dir,
                "--compare-latest", today="2026-11-28"
            )
            self.assertEqual(s_latest, 0)
            self.assertIn("SAME     camp-a", out_latest)

            s_next, out_next, _, _ = run_cli(
                camps, {url: (b"<p>original</p>", "text/html")}, cache_dir,
                today="2026-11-29"
            )
            self.assertEqual(s_next, 0)
            self.assertIn("SAME     camp-a", out_next)

    def test_same_day_format_changes_preserve_observation_order(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache_dir = Path(tmp)
            day_dir = cache_dir / "2026-11-28"
            t10 = datetime.datetime(2026, 11, 28, 10, 0, 0, tzinfo=datetime.timezone.utc)
            t11 = datetime.datetime(2026, 11, 28, 11, 0, 0, tzinfo=datetime.timezone.utc)
            t12 = datetime.datetime(2026, 11, 28, 12, 0, 0, tzinfo=datetime.timezone.utc)

            pdf_bytes = b"%PDF-1.4\npdf-v1\n%%EOF"
            html_bytes = b"<html><body>camp page</body></html>"

            p1 = check_sources.save_snapshot(day_dir, "camp-a", pdf_bytes, True, now=t10)
            p2 = check_sources.save_snapshot(day_dir, "camp-a", html_bytes, False, now=t11)
            self.assertEqual(p1.name, "camp-a.pdf.gz")
            self.assertTrue(p2.name.endswith(".html.gz") and ".run-110000" in p2.name)
            self.assertEqual(check_sources.latest_cached("camp-a", cache_dir=cache_dir), p2)

            p3 = check_sources.save_snapshot(day_dir, "camp-a", pdf_bytes, True, now=t12)
            self.assertTrue(p3.name.endswith(".pdf.gz") and ".run-120000" in p3.name)
            self.assertEqual(check_sources.latest_cached("camp-a", cache_dir=cache_dir), p3)

            # All three files preserved intact
            self.assertEqual(gzip.decompress(p1.read_bytes()), pdf_bytes)
            self.assertEqual(gzip.decompress(p2.read_bytes()), html_bytes)
            self.assertEqual(gzip.decompress(p3.read_bytes()), pdf_bytes)

    def test_same_second_collision_suffixes_sort_numerically(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache_dir = Path(tmp)
            day_dir = cache_dir / "2026-11-28"
            t = datetime.datetime(2026, 11, 28, 12, 0, 0, tzinfo=datetime.timezone.utc)

            saved = []
            # 12 writes in the same second: primary, run-120000, -1 .. -10 (final reverts to v0)
            for i in range(11):
                saved.append(check_sources.save_snapshot(day_dir, "camp-a", f"<p>v{i}</p>".encode(), False, now=t))
            reverted = check_sources.save_snapshot(day_dir, "camp-a", b"<p>v0</p>", False, now=t)
            saved.append(reverted)

            self.assertEqual(len(saved), 12)
            self.assertTrue(reverted.name.endswith(".run-120000-10.html.gz"))
            self.assertEqual(check_sources.latest_cached("camp-a", cache_dir=cache_dir), reverted)
            self.assertEqual(gzip.decompress(reverted.read_bytes()), b"<p>v0</p>")

            # Next day compares against -10 (v0), not -9 (v10)
            url = "https://example.org/camp-a"
            status, out, _, _ = run_cli(
                [camp("camp-a", url)], {url: (b"<p>v0</p>", "text/html")}, cache_dir, today="2026-11-29"
            )
            self.assertEqual(status, 0)
            self.assertIn("SAME     camp-a", out)

    def test_workflow_reports_all_error_run_while_keeping_failure_and_independent_save(self):
        workflow = WORKFLOW_PATH.read_text()
        self.assertIn("id: check", workflow)
        self.assertNotIn("continue-on-error: true", workflow)
        self.assertIn(
            "if: ${{ !cancelled() && (steps.check.outcome == 'success' || steps.check.outcome == 'failure') }}",
            workflow,
        )
        self.assertIn(
            "if: ${{ !cancelled() && steps.check.outcome == 'success' }}",
            workflow,
        )

        report_script = extract_workflow_step_run(workflow, "report")

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            cache_dir = tmp_path / "cache"
            u1, u2 = "https://example.org/a", "https://example.org/b"
            status, out, _, _ = run_cli(
                [camp("camp-a", u1), camp("camp-b", u2)],
                {u1: RuntimeError("HTTP 500"), u2: RuntimeError("timeout")},
                cache_dir,
            )
            self.assertEqual(status, 1)
            (tmp_path / "result.txt").write_text(out)

            # Stub `gh` to capture issue creation offline
            bin_dir = tmp_path / "bin"
            bin_dir.mkdir()
            gh_log = tmp_path / "gh_args.txt"
            gh_body = tmp_path / "gh_body.md"
            gh_stub = bin_dir / "gh"
            gh_stub.write_text(
                "#!/usr/bin/env bash\n"
                "set -euo pipefail\n"
                f'printf "%s\\n" "$@" > "{gh_log}"\n'
                'while [ $# -gt 0 ]; do\n'
                '  if [ "$1" = "--body-file" ]; then\n'
                f'    cp "$2" "{gh_body}"\n'
                '  fi\n'
                '  shift\n'
                'done\n'
            )
            gh_stub.chmod(gh_stub.stat().st_mode | stat.S_IXUSR)

            env = os.environ.copy()
            env["PATH"] = f"{bin_dir}:{env.get('PATH', '')}"
            env["CHECK_OUTCOME"] = "failure"

            proc = subprocess.run(
                ["bash", "-euo", "pipefail", "-c", report_script],
                cwd=tmp_path,
                env=env,
                capture_output=True,
                text=True,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertTrue(gh_body.exists(), "expected gh issue create to run on all-error output")
            body_text = gh_body.read_text()
            self.assertIn("monthly source check failed", body_text)
            self.assertIn("## Fetch errors", body_text)
            self.assertIn("ERROR    camp-a", body_text)
            self.assertIn("ERROR    camp-b", body_text)

            # Missing result.txt (e.g., failure before checker wrote output) exits 0 without invoking gh
            gh_log.unlink()
            gh_body.unlink()
            (tmp_path / "result.txt").unlink()
            proc_empty = subprocess.run(
                ["bash", "-euo", "pipefail", "-c", report_script],
                cwd=tmp_path,
                env=env,
                capture_output=True,
                text=True,
            )
            self.assertEqual(proc_empty.returncode, 0, proc_empty.stderr)
            self.assertFalse(gh_log.exists())
            self.assertIn("No checker output in result.txt", proc_empty.stdout)

    def test_partial_errors_report_without_aborting_all_errors_fail(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache_dir = Path(tmp)
            u_ok = "https://example.org/ok"
            u_bad = "https://example.org/bad"
            camps = [camp("ok-camp", u_ok), camp("bad-camp", u_bad), camp("no-url", "")]
            fetches = {
                u_ok: (b"<p>Hello</p>", "text/html"),
                u_bad: RuntimeError("HTTP 500"),
            }
            status, out, _, _ = run_cli(camps, fetches, cache_dir)
            self.assertEqual(status, 0)
            self.assertIn("NEW      ok-camp", out)
            self.assertIn("ERROR    bad-camp", out)
            self.assertIn("ERROR    no-url", out)
            self.assertIn("Fetch errors (check URL or retry):", out)
            self.assertIn("New baselines saved:", out)

            # All-error run exits nonzero and creates no empty cache directory
            cache_dir2 = Path(tmp) / "all_fail"
            status_all, out_all, _, _ = run_cli([camp("bad-camp", u_bad)], {u_bad: RuntimeError("offline")}, cache_dir2)
            self.assertEqual(status_all, 1)
            self.assertIn("ERROR    bad-camp", out_all)
            self.assertFalse((cache_dir2 / "2026-11-28").exists())


if __name__ == "__main__":
    unittest.main()
