export async function request(
  path,
  { body, method = body === undefined ? "GET" : "POST", signal } = {},
) {
  const response = await fetch(path, {
    method,
    signal,
    cache: "no-store",
    ...(body === undefined
      ? {}
      : {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  const data = await response.json().catch(() => null);
  if (response.ok) return data;
  const error = new Error(
    data?.message || "Workspace request failed (" + response.status + ")",
  );
  error.status = response.status;
  throw error;
}
