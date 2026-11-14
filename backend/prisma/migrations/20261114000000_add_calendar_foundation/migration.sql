-- Apply the authentication and calendar schema together in one transaction.
-- 在同一事务中应用认证和周历所需的数据库变更。
BEGIN;

-- Create the shared user identity for authentication and project records.
-- 建立认证和项目记录共用的用户身份表。
CREATE TABLE "user" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "emailVerified" BOOLEAN NOT NULL DEFAULT false,
    "image" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_pkey" PRIMARY KEY ("id")
);

-- Store Better Auth session tokens and their expiration times.
-- 保存 Better Auth 会话令牌和过期时间。
CREATE TABLE "session" (
    "id" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "token" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "userId" TEXT NOT NULL,

    CONSTRAINT "session_pkey" PRIMARY KEY ("id")
);

-- Store sign-in accounts linked to user identities.
-- 保存与用户身份关联的登录账号。
CREATE TABLE "account" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accessToken" TEXT,
    "refreshToken" TEXT,
    "idToken" TEXT,
    "accessTokenExpiresAt" TIMESTAMP(3),
    "refreshTokenExpiresAt" TIMESTAMP(3),
    "scope" TEXT,
    "password" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "account_pkey" PRIMARY KEY ("id")
);

-- Store expiring verification records used by Better Auth.
-- 保存 Better Auth 使用的限时验证记录。
CREATE TABLE "verification" (
    "id" TEXT NOT NULL,
    "identifier" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "verification_pkey" PRIMARY KEY ("id")
);

-- Record project membership with one row per project and user pair.
-- 以项目和用户的组合为主键保存成员关系。
CREATE TABLE "ProjectMember" (
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,

    CONSTRAINT "ProjectMember_pkey" PRIMARY KEY ("projectId","userId")
);

-- Record weekly availability even when the member submits no intervals.
-- 记录成员的每周空闲提交，允许提交零条区间。
CREATE TABLE "AvailabilitySubmission" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "weekStart" DATE NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AvailabilitySubmission_pkey" PRIMARY KEY ("id")
);

-- Store each submitted interval as a pair of absolute instants.
-- 将每条空闲区间的起止存为实际时间点。
CREATE TABLE "AvailabilityInterval" (
    "submissionId" TEXT NOT NULL,
    "startsAt" TIMESTAMPTZ(3) NOT NULL,
    "endsAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "AvailabilityInterval_pkey" PRIMARY KEY ("submissionId","startsAt")
);

-- Store proposed meeting times under their project and submitter.
-- 保存拟议会议的所属项目、提交者及起止时间。
CREATE TABLE "MeetingSlot" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "startsAt" TIMESTAMPTZ(3) NOT NULL,
    "endsAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MeetingSlot_pkey" PRIMARY KEY ("id")
);

-- Enforce unique email addresses and session tokens, and index auth lookups.
-- 保证邮箱和会话令牌唯一，并为认证查询建立索引。
CREATE UNIQUE INDEX "user_email_key" ON "user"("email");

CREATE UNIQUE INDEX "session_token_key" ON "session"("token");

CREATE INDEX "session_userId_idx" ON "session"("userId");

CREATE INDEX "account_userId_idx" ON "account"("userId");

CREATE INDEX "verification_identifier_idx" ON "verification"("identifier");

-- Support membership lookups by user and weekly submissions by project.
-- 支持按用户查询成员关系，以及按项目读取每周空闲提交。
CREATE INDEX "ProjectMember_userId_idx" ON "ProjectMember"("userId");

CREATE INDEX "AvailabilitySubmission_projectId_userId_idx" ON "AvailabilitySubmission"("projectId", "userId");

-- Allow one weekly submission per project member.
-- 每位项目成员每周只保留一份空闲提交记录。
CREATE UNIQUE INDEX "AvailabilitySubmission_projectId_weekStart_userId_key" ON "AvailabilitySubmission"("projectId", "weekStart", "userId");

-- Index meeting slots by project and start time, and by author.
-- 为拟议会议的项目与开始时间组合、提交者分别建立索引。
CREATE INDEX "MeetingSlot_projectId_startsAt_idx" ON "MeetingSlot"("projectId", "startsAt");

CREATE INDEX "MeetingSlot_createdBy_idx" ON "MeetingSlot"("createdBy");

-- Link sessions and sign-in accounts to their user, with dependent rows removed on user deletion.
-- 将会话和登录账号关联到用户，删除用户时级联删除这些记录。
ALTER TABLE "session" ADD CONSTRAINT "session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "account" ADD CONSTRAINT "account_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Require each membership to reference an existing project and user.
-- 每条成员关系必须引用已存在的项目和用户。
ALTER TABLE "ProjectMember" ADD CONSTRAINT "ProjectMember_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ProjectMember" ADD CONSTRAINT "ProjectMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Tie weekly availability to the exact project membership and each interval to its submission.
-- 将每周空闲提交绑定到该项目中的成员关系，并将区间绑定到所属提交。
ALTER TABLE "AvailabilitySubmission" ADD CONSTRAINT "AvailabilitySubmission_projectId_userId_fkey" FOREIGN KEY ("projectId", "userId") REFERENCES "ProjectMember"("projectId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AvailabilityInterval" ADD CONSTRAINT "AvailabilityInterval_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "AvailabilitySubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Link each slot to its project and preserve its author while the slot exists.
-- 将拟议会议关联到所属项目，并在时段记录存在期间保留其提交者。
ALTER TABLE "MeetingSlot" ADD CONSTRAINT "MeetingSlot_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "MeetingSlot" ADD CONSTRAINT "MeetingSlot_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Require every half-open interval to end after it starts.
-- 所有左闭右开区间的结束时间必须晚于开始时间。
ALTER TABLE "AvailabilityInterval" ADD CONSTRAINT "AvailabilityInterval_valid_range" CHECK ("startsAt" < "endsAt");
ALTER TABLE "MeetingSlot" ADD CONSTRAINT "MeetingSlot_valid_range" CHECK ("startsAt" < "endsAt");

COMMIT;
