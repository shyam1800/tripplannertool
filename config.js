/* ─────────────────────────────────────────────────────────────────────────
   Google Drive sync settings — replace the TWO placeholders below.
   See README.md ("Google Cloud setup") for where to get each value.
   Never put a client secret, token or any of your data in this file.
   ───────────────────────────────────────────────────────────────────────── */
window.TRIP_CONFIG = {
  // PLACEHOLDER 1 — OAuth client ID from Google Cloud Console (type: Web application)
  GOOGLE_CLIENT_ID: '1033492721313-54q0ifvktd2htmqviadecah6bf244klm.apps.googleusercontent.com',

  // PLACEHOLDER 2 — link to the Google Drive folder that should hold the data file.
  // (A link straight to an existing trip-budget-data.json file also works.)
  GOOGLE_DRIVE_LINK: 'https://drive.google.com/drive/folders/1DYfvWcsT83xaKZQ0PWwyQg9jU4VYtptZ?usp=sharing',

  // Name of the data file kept in that folder.
  DATA_FILE_NAME: 'trip-budget-data.json',

  // Permission the app asks for. Reading and writing inside a folder you created
  // yourself needs full Drive access (README explains why drive.file is not enough).
  // To use the narrower 'https://www.googleapis.com/auth/drive.file' instead, set
  // GOOGLE_DRIVE_LINK to '' — the app then keeps the file in "My Drive" itself.
  GOOGLE_SCOPE: 'https://www.googleapis.com/auth/drive'
};
