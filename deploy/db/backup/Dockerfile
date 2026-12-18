# The backup job: pg_dump and pg_restore from the image the database runs, plus rclone.
# Built on the database server by `docker compose up -d --build`.

# The same image as `db` in ../compose.yaml: pg_dump must never be older than the server.
FROM docker.io/postgis/postgis:17-3.5
# rclone comes straight from its image. A named stage for it would be the usual way, but Podman
# building for Compose leaves that stage's container behind on every build.
COPY --from=docker.io/rclone/rclone:1.76.1 /usr/local/bin/rclone /usr/local/bin/rclone
COPY backup.sh /usr/local/bin/backup
USER postgres
ENTRYPOINT ["backup"]
CMD ["schedule"]
