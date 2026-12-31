-- Two roles: "admin" and "user". Older team members become users.
ALTER TABLE "users" ALTER COLUMN "role" SET DEFAULT 'user',
ADD COLUMN "is_active" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN "can_send_bulk" INTEGER NOT NULL DEFAULT 0;
UPDATE "users" SET "role" = 'user' WHERE "role" <> 'admin';

-- Templates, contacts and campaigns belong to one person.
ALTER TABLE "templates" ADD COLUMN "user_id" INTEGER;
ALTER TABLE "contacts" ADD COLUMN "user_id" INTEGER;
ALTER TABLE "campaigns" ADD COLUMN "user_id" INTEGER,
ADD COLUMN "deleted_at" TEXT;

-- DropIndex
DROP INDEX "contacts_email_key";

-- CreateIndex
CREATE INDEX "templates_user_id_idx" ON "templates"("user_id");
CREATE UNIQUE INDEX "contacts_user_id_email_key" ON "contacts"("user_id", "email");
CREATE INDEX "campaigns_user_id_idx" ON "campaigns"("user_id");

-- The email accounts each user may send from.
CREATE TABLE "user_sender_accounts" (
    "user_id" INTEGER NOT NULL,
    "sender_account_id" INTEGER NOT NULL,

    CONSTRAINT "user_sender_accounts_pkey" PRIMARY KEY ("user_id","sender_account_id")
);
CREATE INDEX "user_sender_accounts_sender_account_id_idx" ON "user_sender_accounts"("sender_account_id");

-- AddForeignKey
ALTER TABLE "templates" ADD CONSTRAINT "templates_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "user_sender_accounts" ADD CONSTRAINT "user_sender_accounts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "user_sender_accounts" ADD CONSTRAINT "user_sender_accounts_sender_account_id_fkey" FOREIGN KEY ("sender_account_id") REFERENCES "sender_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
