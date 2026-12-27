const name = "ANTHROPIC_API_KEY";
const cursorKey = process.env.CURSOR_API_KEY ?? "";
const value = process.env[name] ?? "";

if (cursorKey.length === 0 || value.length === 0) {
  console.log("NOT_SET");
  process.exit(1);
}

const response = await fetch(`https://api.cursor.com/v1/me/secrets/${name}`, {
  method: "PUT",
  headers: {
    "Content-Type": "application/json",
    Authorization: `Bearer ${cursorKey}`,
  },
  body: JSON.stringify({ value, type: "runtime_secret" }),
});

console.log(response.status);
if (response.status !== 200 && response.status !== 201) {
  process.exit(1);
}
