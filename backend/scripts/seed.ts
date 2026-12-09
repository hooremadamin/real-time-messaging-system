/**
 * Demo data: four users (password "password123") and one group with all of them.
 * Safe to run more than once.   npm run db:seed
 */
import { prisma } from "../src/db/prisma.js";
import { hashPassword } from "../src/auth/password.js";

const people = ["alice", "bob", "carol", "dave"];

async function main() {
  const passwordHash = await hashPassword("password123");
  const users = [];
  for (const username of people) {
    users.push(
      await prisma.user.upsert({
        where: { username },
        update: {},
        create: { username, displayName: username[0]!.toUpperCase() + username.slice(1), passwordHash },
      }),
    );
  }

  const existing = await prisma.conversation.findFirst({ where: { type: "GROUP", name: "Demo group" } });
  if (!existing) {
    await prisma.conversation.create({
      data: {
        type: "GROUP",
        name: "Demo group",
        createdById: users[0]!.id,
        members: { create: users.map((u, i) => ({ userId: u.id, role: i === 0 ? ("OWNER" as const) : ("MEMBER" as const) })) },
      },
    });
  }
  console.log(`Seeded users: ${people.join(", ")} (password: password123) and "Demo group".`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
