import { NextResponse } from "next/server";

/** Something the person asking can understand or fix: its message is sent to them. */
export class RequestError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/**
 * The reply when a request fails. Any message but a RequestError's stays in the server's
 * log: errors from the database and other services name tables, columns and accounts.
 */
export function errorResponse(route: string, error: unknown) {
  if (error instanceof RequestError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  console.error(`[${route}] request failed:`, error);
  return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 500 });
}
