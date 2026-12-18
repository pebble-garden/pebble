-- Locations are PostGIS geography points, and distance is only ever computed by PostGIS.
-- Creating the extension needs a superuser. Where the API's role is not one, a superuser runs
-- this statement once in the database beforehand, and it is then a no-op here.
create extension if not exists postgis;
--> statement-breakpoint
-- The type of every location column (`geographyPoint` in src/db/columns.ts): a longitude and
-- latitude on the WGS 84 spheroid.
create domain geography_point as geography(Point, 4326);
