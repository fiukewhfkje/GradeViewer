# Primary address

This Worker keeps the original v1 CredentialVault in sunset mode. The public app uses the existing gradeviewer-hosted service and its Directory and UserVault objects. Keep both Workers. Never apply the destructive v2 migration to this address.

From this branch with web dependencies installed, run `bash primary/build.sh` and use the primary/wrangler.jsonc configuration with Wrangler. Keep the existing APP_PASSWORD secret. Roll back the primary Worker to version a8862ab6-50fe-4107-9685-05ef01612a95 to restore the previous personal app if necessary. Review the old Cloudflare Builds connection before pushing main.

On the original device, /api/personal-backup uses the old password and the original browser database to download an encrypted backup. Keep the file private. The hosted app uses a separate database. Test the import before clearing any browser storage.
