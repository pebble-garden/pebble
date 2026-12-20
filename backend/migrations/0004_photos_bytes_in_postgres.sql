CREATE TABLE "photo_bytes" (
	"photo_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"bytes" "bytea" NOT NULL,
	CONSTRAINT "photo_bytes_photo_owner_unique" UNIQUE("photo_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "photos" DROP CONSTRAINT "photos_object_key_unique";--> statement-breakpoint
ALTER TABLE "photos" ALTER COLUMN "id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "photo_bytes" ADD CONSTRAINT "photo_bytes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photos" ADD CONSTRAINT "photos_bytes_fk" FOREIGN KEY ("id","user_id") REFERENCES "public"."photo_bytes"("photo_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photos" DROP COLUMN "object_key";