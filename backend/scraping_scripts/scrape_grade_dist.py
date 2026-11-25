import json
import math
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from psycopg2.extras import execute_values

import psycopg2
from dotenv import load_dotenv
import os

import requests

load_dotenv()

session = requests.Session()
session.headers.update({
    "accept": "*/*",
    "accept-language": "en-US,en;q=0.9",
    "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
    "x-requested-with": "XMLHttpRequest"
  })

DATABASE_URL = os.getenv("DATABASE_URL")
conn = psycopg2.connect(DATABASE_URL)
cur = conn.cursor()


GRADE_URL = "https://anex.us/grades/getData/"

# minimum seconds between requests across all workers, override with --delay=2.5
MIN_INTERVAL = float(next((a.split("=")[1] for a in sys.argv if a.startswith("--delay=")), 1.0))

def parse_prof(prof: str):
    """'SMITH J R' -> ('SMITH', 'J'), 'DE LA CRUZ M' -> ('DE LA CRUZ', 'M')"""
    tokens = (prof or "").split()
    if not tokens:
        return "", ""
    i = len(tokens)
    while i > 1 and len(tokens[i - 1]) <= 2:
        i -= 1
    initials = tokens[i:]
    return " ".join(tokens[:i]), (initials[0][0] if initials else "")

def parse_gpa(value):
    """Returns a float in [0, 4], or None if anex has no usable GPA"""
    try:
        gpa = float(value)
    except (TypeError, ValueError):
        return None
    return None if math.isnan(gpa) or not 0 <= gpa <= 4 else gpa

cooldown_until = 0.0
cooldown_lock = threading.Lock()

def wait_for_cooldown():
    while True:
        remaining = cooldown_until - time.time()
        if remaining <= 0:
            return
        time.sleep(min(remaining, 5))

rate_lock = threading.Lock()
next_request_at = 0.0

def wait_for_slot():
    """Spaces request start times at least MIN_INTERVAL apart, no matter how many workers there are"""
    global next_request_at
    with rate_lock:
        now = time.time()
        start = max(now, next_request_at)
        next_request_at = start + MIN_INTERVAL
    time.sleep(start - now)

def start_cooldown(seconds):
    """Pauses every worker, so a struggling server isn't hit by all of them at once"""
    global cooldown_until
    with cooldown_lock:
        cooldown_until = max(cooldown_until, time.time() + seconds)

def get_grade_dist(dept: str, num: str):
    """Gets the grade distributions for one class"""
    data = {
        "dept": dept,
        "number": num
    }
    for attempt in range(1, 6):
        wait_for_cooldown()
        wait_for_slot()
        try:
            r = session.post(GRADE_URL, data=data, timeout=60)
            if r.status_code == 429 or r.status_code >= 500:
                raise requests.exceptions.HTTPError(f"HTTP {r.status_code}")
            r.raise_for_status()
            break
        except requests.exceptions.RequestException as e:
            delay = min(15 * 2 ** (attempt - 1), 120)
            print(f"[WARN] {dept} {num} attempt {attempt} ({type(e).__name__}), pausing all workers {delay}s")
            start_cooldown(delay)
    else:
        return None
    try:
        data = r.json()
    except ValueError:
        return []
    dist = []
    for c in data.get("classes") or []:
        last_name, first_initial = parse_prof(c.get("prof", ""))
        if not last_name:
            continue
        cd = {
            "section" : c["section"],
            "last_name" : last_name,
            "first_initial" : first_initial,
            "year" : c["year"],
            "semester" : c["semester"],
            "gpa" : parse_gpa(c.get("gpa"))
        }
        dist.append(cd)

    return dist

def get_course_list():
    """Returns all unique pairs of (dept_code, course_number) found in the syllabi table.
    Courses that already have grades are skipped unless --all is passed"""

    skip = "" if "--all" in sys.argv else """
        WHERE NOT EXISTS (
            SELECT 1 FROM grade_distributions g
            WHERE g.dept::text = s.dept::text AND g.course_number = s.course_number
        )"""
    cur.execute(f"""
        SELECT DISTINCT s.dept, s.course_number
        FROM syllabi s{skip}
        ORDER BY s.dept, s.course_number;
    """)

    return cur.fetchall()

def print_grades(grade_dist: list[dict], dept_code, course_num):
    print("=====", dept_code, course_num, "=====")
    for g in grade_dist:
        name_width = 15
        full_name = (g["last_name"] + " " + g["first_initial"])[:name_width]
        full_name += " " * (name_width - len(full_name))

        term_width = 6
        full_term = (g["semester"])[:term_width]
        full_term += " " * (term_width - len(full_term))
        full_term += " " + g["year"]

        print(f"{g['section']} {full_name} {full_term} {g['gpa']}")

def save_grades(grade_dist: list[dict], dept_code, course_num):
    rows = [(
        dept_code,
        course_num,
        g["section"],
        g["last_name"],
        g["first_initial"],
        g["semester"],
        g["year"],
        g["gpa"]
        ) for g in grade_dist]
    execute_values(cur, """
        INSERT INTO grade_distributions (dept, course_number, section_number, last_name, first_initial, semester, year, gpa)
            VALUES %s
            ON CONFLICT(dept, course_number, section_number, last_name, first_initial, semester, year) DO NOTHING
        """, rows)

    print(f"[{dept_code} {course_num}] Saved {len(grade_dist)} grades")

if __name__ == "__main__":
    course_list = get_course_list()
    print(f"Found {len(course_list)} courses. Getting grades...")

    ex = ThreadPoolExecutor(max_workers=1)
    try:
        results = ex.map(lambda c: get_grade_dist(*c), course_list)
        for i, ((dept, course_num), data) in enumerate(zip(course_list, results)):
            print(i, end=' ')
            if data is None:
                print(f"[FAIL] {dept} {course_num}, will retry next run")
                continue
            try:
                save_grades(data, dept, course_num)
                conn.commit()
            except psycopg2.Error as e:
                conn.rollback()
                print(f"[DB ERROR] {dept} {course_num}: {e}")
    except KeyboardInterrupt:
        conn.rollback()
        print("\nInterrupted")
        os._exit(1)
    finally:
        ex.shutdown(wait=False, cancel_futures=True)
        conn.rollback()
