-- One membership per person per company. With two rows, removing one would leave
-- the person inside through the other.
CREATE UNIQUE INDEX "member_organizationId_userId_uidx" ON "member" ("organizationId", "userId");
