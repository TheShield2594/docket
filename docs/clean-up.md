# Deleting what's past its time

The worker (`pnpm --filter web worker`, or the `worker` service with Docker) does this when it starts and
every hour after. There's nothing to set up. It deletes:

- submitted responses older than their form's limit (Settings, Data in the form's draft), with their notes, history and files
- "save and finish later" links that have run out, and the unfinished answers left with no link
- links to change a response, 90 days after they were made
- uploads that were never sent with a response, after a day

An admin can see when it last finished under Settings, Server. Each form's page shows how many responses its
limit deleted on which day. Nothing else about them is kept.

**Making a limit shorter** also counts for responses that are already here. Once the new version is published,
those past the new limit go at the next run. Publishing warns about it first.

It can be stopped at any point and run again. Two never run at once, wherever they're started: the second one
notices and does nothing.

## Without the worker

Run it from cron or a systemd timer instead, every hour:

```
17 * * * * cd /srv/docket && pnpm --filter web db:cleanup
```

Or with systemd, `/etc/systemd/system/docket-cleanup.service`:

```ini
[Service]
Type=oneshot
User=docket
WorkingDirectory=/srv/docket
ExecStart=/usr/bin/env pnpm --filter web db:cleanup
```

and `docket-cleanup.timer` beside it, turned on with `systemctl enable --now docket-cleanup.timer`:

```ini
[Timer]
OnCalendar=hourly
RandomizedDelaySec=5min
Persistent=true

[Install]
WantedBy=timers.target
```

To run it now with Docker: `docker compose run --rm web clean-up`.
