"""Process LightRead issue events using the local review and release policy."""
import datetime as dt
import fcntl
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import time
import tempfile


REPO = "yzfly/LightRead"
BASE = "main"
# First commit enabling issues.opened on main (907bc60).
START = 1795959722


def read_json(*args):
    return json.loads(subprocess.check_output(args, text=True))


def collect(db, repo, base, start):
    # An overlap covers concurrent pages and Actions' eventual visibility.
    last = db.execute("SELECT cutoff FROM cursor").fetchone()
    since = max(start, last[0] - 3600) if last else start
    stamp = dt.datetime.fromtimestamp(since, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    now = int(time.time())
    path = f"repos/{repo}/actions/workflows/issue-iteration.yml/runs?per_page=100&created=%3E%3D{stamp}"
    pages = read_json("gh", "api", "--paginate", "--slurp", path)
    for page in pages:
        for run in reversed(page["workflow_runs"]):
            match = re.fullmatch(r"Issue ([1-9][0-9]*)", run["display_title"])
            if not match or run["head_branch"] != base or run["event"] not in ("issues", "workflow_dispatch"):
                continue
            number = int(match[1])
            if db.execute("INSERT OR IGNORE INTO receipts VALUES (?)", (run["id"],)).rowcount == 0:
                continue
            db.execute("INSERT OR IGNORE INTO jobs(number) VALUES (?)", (number,))
            if run["event"] == "workflow_dispatch":
                db.execute("UPDATE jobs SET status='pending', attempts=0, due=0 WHERE number=?", (number,))
    db.execute("DELETE FROM cursor")
    db.execute("INSERT INTO cursor VALUES (?)", (now,))
    db.commit()


def issue_state(repo, number):
    data = read_json("gh", "api", f"repos/{repo}/issues/{number}")
    return "pr" if "pull_request" in data else data["state"]


def work(repo, number, base, root):
    state = issue_state(repo, number)
    if state != "open":
        return state
    path = root / f"issue-{number}"
    if not path.exists():
        # Publish a complete checkout atomically. A failed clone is disposable.
        with tempfile.TemporaryDirectory(dir=root) as tmp:
            checkout = Path(tmp) / "checkout"
            subprocess.run(["git", "clone", "--quiet", "--branch", base, f"https://github.com/{repo}.git", checkout], check=True)
            subprocess.run(["git", "-C", checkout, "switch", "-c", f"issue/{number}"], check=True)
            for key in ("user.name", "user.email"):
                value = subprocess.run(["git", "config", "--get", key], capture_output=True, text=True)
                if value.returncode == 0:
                    subprocess.run(["git", "-C", checkout, "config", key, value.stdout.strip()], check=True)
            subprocess.run(["git", "-C", checkout, "config", "credential.https://github.com.helper",
                            "!gh auth git-credential"], check=True)
            checkout.rename(path)
    policy = Path(__file__).with_name("prompt.md").read_text()
    instructions = f"本轮仅处理 {repo} 的 GitHub issue #{number}。\n{policy}"
    report = root / f"issue-{number}.md"
    with (root / f"issue-{number}.log").open("a") as log:
        subprocess.run(["codex", "exec", "--approve-for-me", "--cd", str(path), "-o", str(report), instructions],
                       check=True, stdout=log, stderr=subprocess.STDOUT)
    return "review" if issue_state(repo, number) == "open" else "closed"


def main():
    root = Path(os.environ["STATE_DIRECTORY"])
    root.mkdir(mode=0o700, exist_ok=True, parents=True)
    with (root / "worker.lock").open("a") as lock, sqlite3.connect(root / "queue.sqlite") as db:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        db.executescript("""
            CREATE TABLE IF NOT EXISTS cursor(cutoff INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS receipts(run INTEGER PRIMARY KEY);
            CREATE TABLE IF NOT EXISTS jobs(number INTEGER PRIMARY KEY,
                status TEXT DEFAULT 'pending', attempts INTEGER DEFAULT 0, due INTEGER DEFAULT 0);
        """)
        collect(db, REPO, BASE, START)
        for number, attempts in db.execute(
            "SELECT number, attempts FROM jobs WHERE status='pending' AND due<=? ORDER BY number",
            (int(time.time()),)
        ).fetchall():
            # Reserve a retry before launching. Crashes leave a recoverable job.
            attempts += 1
            db.execute("UPDATE jobs SET attempts=?, due=? WHERE number=?",
                       (attempts, int(time.time()) + min(3600, 120 * attempts), number))
            db.commit()
            try:
                result = work(REPO, number, BASE, root)
            except (subprocess.SubprocessError, OSError) as error:
                print(f"#{number} attempt {attempts}: {error}", flush=True)
                result = "pending" if attempts < 3 else "needs-attention"
            db.execute("UPDATE jobs SET status=? WHERE number=?", (result, number))
            db.commit()
            print(f"#{number} {result}", flush=True)


if __name__ == "__main__":
    main()
