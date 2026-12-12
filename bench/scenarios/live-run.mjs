export default async ({ drive }) => {
  await drive.click('app.bar."Start"');
  await new Promise((r) => setTimeout(r, 2000));
  await drive.click('app.bar."Stop"');
};
