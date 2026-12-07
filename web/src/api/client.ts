import createClient from "openapi-fetch";
import type { paths } from "./schema";

/** Typed REST client; the types are generated from the FastAPI OpenAPI document (`pnpm gen:api`). */
export const api = createClient<paths>({ baseUrl: "/" });
