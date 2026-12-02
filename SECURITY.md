# Security

This is a privately maintained fork of the archived `microsoft/react-native-code-push`. Please do
not report security issues in public issues. Contact the maintainer privately through GitHub
(https://github.com/RMabroukS) with a description, affected versions and, if possible, a way to
reproduce.

Notes:

- Update **code signing** (`CodePushPublicKey`) is still present in the native code but is not part
  of the current release process; until it is enabled, the integrity of updates relies on HTTPS
  between the app and your server and on the package hash checks done by the native code.
- Always use an `https://` server URL in production builds.
