# Early-access safety operations

Operational owner: Pebble development team. Public support/privacy/child-safety
contact: `support@pebble.garden`, confirmed monitored by the operator for
this release. An implemented report receipt is not a guarantee of moderation.

## Required ongoing human work

- Monitor the support mailbox and the `reports` table in the API's database.
  In-app reports are stored in that table; they are **not automatically emailed**,
  and no screen or API route shows them. Assign someone on the team to
  [read it](#reading-reports) at least daily and whenever an urgent concern is
  received. This is an operational responsibility, not an automated SLA.
- Review reports and necessary context only with authorized administrative access
  to the database. Do not put private reports, messages, tokens or photos into
  public issues/logs.
- Prioritize threats, exploitation, suspected minors and account compromise. For
  immediate danger, contact appropriate emergency services. Do not ask a reporter
  to download or resend suspected CSAM, and do not circulate that material.
- For suspected CSAM/exploitation: restrict access, preserve necessary evidence
  under a lawful, access-controlled process, consult applicable reporting duties,
  and report to the appropriate authority (including NCMEC where applicable).
  The public child-safety contact must remain reachable. Obtain qualified advice
  on reporting/retention obligations; app code is not a substitute for that process.
- Restrict offending accounts by [suspending them](#suspending-an-account), or
  remove content, through a controlled administrator session. Verify the action and
  its cross-feature consequences. A user's block is not an administrative ban: it
  only cuts those two people off from each other, and it deletes nothing.
- Keep a restricted incident record of receipt, reviewer, decision, timestamps and
  appeal/correction handling. Do not promise a resolution time that cannot be met.

## Reading reports

For the [production node stack](DEPLOY.md), use an authorized session on the
current database leader. The `db` service connects locally, so another node
can show stale reports and refuse account changes. Disable psql history for
this session to keep account identifiers out of the history file.

```sh
cd /srv/pebble
docker compose exec db psql -X -v HISTFILE=/dev/null -U pebble -d pebble
```

Check the connection before reviewing reports or changing an account.

```sql
select current_database(), pg_is_in_recovery() as replica,
       current_setting('transaction_read_only') as read_only;
```

Expect `pebble`, `f` and `off`. If the node is a replica, reconnect on the
leader. After a connection loss, recheck the account before retrying a change.
`\x on` shows one column per line, which suits the reporter's words.

The queue, newest first:

```sql
select r.id, r.received_at, r.reason, r.context,
       r.reporter_id, reporter.email as reporter_email,
       r.target_id, target.email as target_email, profile.username as target_username,
       target.banned_until as target_suspended_until
from reports r
left join users reporter on reporter.id = r.reporter_id
left join users target on target.id = r.target_id
left join profiles profile on profile.user_id = r.target_id
where r.received_at > now() - interval '2 days'
order by r.received_at desc;
```

- `reason` is one of Harassment, Inappropriate content, Impersonation, Safety concern, Other.
  `context` is what the reporter wrote, exactly as written; it may be empty.
- `reporter_id` is empty once the reporter has deleted their account. The report stays.
- `target_email` is empty when no account has `target_id`: the account was deleted, or the id
  never belonged to one. The app does not check the id, so that a report tells the sender
  nothing about the other account.
- A person can send 5 reports within an hour and 20 within 24 hours. Nobody is told about a
  report, least of all the account it is about, and the sender only ever gets a receipt back.

Every report about one account:

```sql
select r.id, r.received_at, r.reason, r.context, r.reporter_id
from reports r
where r.target_id = '00000000-0000-0000-0000-000000000000'
order by r.received_at desc;
```

The accounts reported most in the last 30 days. `reporters` counts the reporters who still
have an account:

```sql
select r.target_id, count(*) as reports, count(distinct r.reporter_id) as reporters, max(r.received_at) as latest
from reports r
where r.received_at > now() - interval '30 days'
group by r.target_id
order by reporters desc, reports desc, latest desc;
```

The account behind an email address or a username, for a concern that arrives by mail:

```sql
select u.id, u.email, u.created_at, u.banned_until, p.username, p.display_name
from users u
left join profiles p on p.user_id = u.id
where u.email = lower('someone@example.edu') or p.username = 'someone';
```

A report holds the reporter's words and the two account ids, and nothing else about either
account. Deleting an account, by its owner in Settings or by hand, removes its profile, its
photos, its blocks and its conversations with their messages, for both people in each
conversation. So while a report about an account is open, suspend the account rather than
delete it, and preserve what a lawful process needs before it goes.

## Suspending an account

A suspension is a time in `users.banned_until`. Until that time the account cannot sign in,
the sessions it has are refused on their next request, its open app is disconnected within
half a minute, and Friends and Dating stop showing it. It ends no connection and deletes
nothing.

```sql
update users set banned_until = now() + interval '30 days'
where id = '00000000-0000-0000-0000-000000000000'
returning id, email, banned_until;
```

Give a time, however far ahead (`now() + interval '100 years'`). The database refuses
`infinity`.

To lift a suspension:

```sql
update users set banned_until = null
where id = '00000000-0000-0000-0000-000000000000'
returning id, email, banned_until;
```

To check one account, and to list every account suspended now:

```sql
select id, email, banned_until, coalesce(banned_until > now(), false) as suspended
from users
where id = '00000000-0000-0000-0000-000000000000';

select id, email, banned_until from users where banned_until > now() order by banned_until;
```

A suspended person who tries to sign in is told the account is suspended.

## Deletion requests

Public resource: `https://pebble.garden/delete-account`. The app also has a real
Settings deletion path. Verify ownership before acting on email requests; never
request passwords or sign-in codes. Before deleting an account by hand, look for
[reports about it](#reading-reports). Explain what is kept: the reports the person
sent stay without their identity, reports about them stay with their account id,
and server logs and offsite backups keep what they hold until they expire
([DEPLOY.md](DEPLOY.md#backups-and-restore)). Their conversations are deleted, for
the other person too. Avoid claiming that uninstalling or signing out deletes
server data. Handle manual requests in a restricted session and record
confirmation, not simulated success. No universal retention duration or
email-completion deadline is configured.

## Release boundaries

The app is 18+ based on declared birthdate plus server admission checks, not identity
verification. Saved birthday corrections go through support. Safeguards reduce
risk but cannot establish that every account's age is genuine. Continue abuse
monitoring after launch. Before a later Play submission, identify the responsible
child-safety contact and complete required declarations; publication is separate.
