import type { TestProject } from 'vitest/node';

/** Testy běží proti PostgreSQL; každý testovací soubor dostane vlastní schéma. */
export async function setup(project: TestProject) {
  project.provide('databaseUrl', process.env.TEST_DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54322/postgres');
}

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}
