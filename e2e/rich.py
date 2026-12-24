"""A fuller training history for the design shots: 20 weeks of runs (easy, threshold, long, a 10K race),
getting a little fitter each week, so the screens that need history (fitness, the ghost, progress) have it.
Usage: rich.py <fixture dir in> <fixture dir out>"""
import json, os, shutil, sys, datetime as dt

src, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)
for f in os.listdir(src):
    shutil.copy(os.path.join(src, f), out)
p = os.path.join(out, "garmin.json")
fx = json.load(open(p))
acts = fx["/activitylist-service/activities/search/activities"]
details = fx["/activity-service/activity/21000000001/details"]
today = dt.date.today()
nid = 21000001000


def add(day, name, laps, hr, hour=18):
    global nid
    nid += 1
    dist = sum(l[0] for l in laps)
    dur = sum(l[1] for l in laps)
    start = dt.datetime.combine(day, dt.time(hour, 0))
    acts.append({"activityId": nid, "activityName": name, "startTimeLocal": start.strftime("%Y-%m-%d %H:%M:%S"),
                 "startTimeGMT": (start - dt.timedelta(hours=1)).strftime("%Y-%m-%d %H:%M:%S"), "activityType": {"typeKey": "running"},
                 "eventType": {"typeKey": "race" if "race" in name.lower() else "uncategorized"}, "distance": dist, "duration": dur,
                 "movingDuration": dur, "elapsedDuration": dur, "elevationGain": 30, "averageHR": hr, "maxHR": hr + 12})
    fx[f"/activity-service/activity/{nid}/splits"] = {"lapDTOs": [{"distance": d, "duration": t, "movingDuration": t, "averageSpeed": d / t,
        "averageHR": h, "maxHR": h + 6, "averageRunCadence": 176, "elevationGain": 2} for (d, t, h) in laps]}
    fx[f"/activity-service/activity/{nid}/details"] = details


start = today - dt.timedelta(days=7 * 20)
start -= dt.timedelta(days=start.weekday())
for w in range(20):
    mon = start + dt.timedelta(days=7 * w)
    k = w / 19  # 0 → 1: fitter over the weeks
    if mon + dt.timedelta(days=6) >= today:
        break
    easy = round(318 - 14 * k)  # s/km
    add(mon + dt.timedelta(days=1), "Saint-Genis-Pouilly - Easy 12 km + strides" if w % 2 else "Easy run", [(1000, easy, 140)] * (8 + w % 3), 141)
    thr = round(262 - 12 * k)
    add(mon + dt.timedelta(days=2), "Saint-Genis-Pouilly - Threshold 2×15 min @ 3:34–3:37", [(1000, easy, 142)] * 2 + [(3000, thr * 3, 168), (500, 180, 145)] * 3 + [(1000, easy, 145)] * 2, 160)
    add(mon + dt.timedelta(days=4), "Easy run", [(1000, easy + 5, 139)] * 8, 139)
    if w == 13:
        add(mon + dt.timedelta(days=6), "Geneva 10K race", [(1000, 236, 176)] * 10, 177, 10)
    else:
        lr = 16 + min(10, w // 2)
        add(mon + dt.timedelta(days=6), "Prévessin-Moëns - Long 24 km, last 4 at marathon pace", [(1000, easy - 10, 146)] * lr, 146, 9)
# This week: a session today with a long watch-workout name (the run shown on the week and on Runs).
add(today, "Saint-Genis-Pouilly - Threshold 2×15 min @ 3:34–3:37", [(1000, 330, 135)] * 3 + [(4100, 900, 180), (460, 180, 155), (4050, 900, 184)] + [(1000, 320, 150)] * 2, 161, 19)
# Three weeks on, easy runs on the days with a session: shots.py moves its clock to that Friday to fix one.
nxt = today + dt.timedelta(days=21 - today.weekday())
for k in (1, 2, 3):
    add(nxt + dt.timedelta(days=k), "County Kerry Running", [(1000, 345, 138)] * 9, 138, 9)
json.dump(fx, open(p, "w"))
print("runs:", len(acts))
