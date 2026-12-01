import { welcomeBlockFor } from "portal/gallery-welcome.js";
import { gallerySourceOf } from "portal/gallery-state.js";
import {
  authEnabled,
  authMethod,
  authService,
  signInPath,
  spacesOpen,
} from "./auth.server.js";

/**
 * The welcome block of the home page for the person who asks, read once on
 * the server like the header (`header-state.server.js`): `null` for a member,
 * for the operator's file gallery and for a server that signs nobody in,
 * else what the block needs (`portal/gallery-welcome.js`). A status that
 * cannot be read is a visitor's, as in the header. The services are given
 * by the tests.
 */
export async function homeWelcome({
  requestHeaders,
  locale,
  source,
  enabled = authEnabled,
  auth = authService,
  open = spacesOpen,
}) {
  // The file gallery asks nothing of the sign-in.
  if (gallerySourceOf(source) === "files") return null;
  const signsIn = enabled();
  let authentication = { enabled: signsIn, authenticated: false };
  if (signsIn && requestHeaders) {
    try {
      authentication = await auth().status(requestHeaders);
    } catch {
      authentication = {
        enabled: true,
        authenticated: false,
        method: authMethod(),
        signInPath: signInPath(),
      };
    }
  }
  return welcomeBlockFor({
    locale,
    source,
    authentication,
    enabled: signsIn,
    spacesOpen: open(),
  });
}
