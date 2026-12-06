ALTER TABLE "Project" ADD COLUMN "inviteCode" UUID NOT NULL DEFAULT gen_random_uuid();

CREATE UNIQUE INDEX "Project_inviteCode_key" ON "Project"("inviteCode");
