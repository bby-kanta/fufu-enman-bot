import type { Context } from "hono";

const titles: Record<number, string> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  409: "Conflict",
  413: "Payload Too Large",
  422: "Unprocessable Entity",
  429: "Too Many Requests",
  500: "Internal Server Error"
};

export function problem(
  c: Context,
  status: 400 | 401 | 403 | 404 | 405 | 409 | 413 | 422 | 429 | 500,
  detail: string
): Response {
  return c.json(
    {
      type: "about:blank",
      title: titles[status] ?? "Error",
      status,
      detail
    },
    status,
    {
      "content-type": "application/problem+json"
    }
  );
}
