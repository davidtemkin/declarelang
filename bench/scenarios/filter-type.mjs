export default async ({ drive }) => {
  await drive.click("app.bar.0");
  await drive.type("l");
  await drive.settleMotion();
  await drive.type("o");
  await drive.settleMotion();
  await drive.click('app.bar."Sort by amount"');
  await drive.settleMotion();
};
