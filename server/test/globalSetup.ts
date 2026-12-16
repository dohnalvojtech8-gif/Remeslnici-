import fs from 'node:fs';
import type { TestProject } from 'vitest/node';
import { MongoMemoryServer } from 'mongodb-memory-server';

let mongod: MongoMemoryServer | undefined;

export async function setup(project: TestProject) {
  // V prostředí bez přístupu k fastdl.mongodb.org lze použít lokální binárku.
  if (!process.env.MONGOMS_SYSTEM_BINARY && fs.existsSync('/opt/mongodb/mongod')) {
    process.env.MONGOMS_SYSTEM_BINARY = '/opt/mongodb/mongod';
  }
  if (process.env.TEST_MONGO_URL) {
    project.provide('mongoUri', process.env.TEST_MONGO_URL);
    return;
  }
  mongod = await MongoMemoryServer.create();
  project.provide('mongoUri', mongod.getUri());
}

export async function teardown() {
  await mongod?.stop();
}

declare module 'vitest' {
  export interface ProvidedContext {
    mongoUri: string;
  }
}
