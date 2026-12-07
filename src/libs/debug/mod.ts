export function debug(...values: unknown[]) {
  if (process.env.NODE_ENV === "production")
    return
  else
    console.debug(...values)
}