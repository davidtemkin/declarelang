export default async ({ drive }) => {
  await drive.click('app.bar."Create 1,000 rows"');
  await drive.settleMotion();
};
