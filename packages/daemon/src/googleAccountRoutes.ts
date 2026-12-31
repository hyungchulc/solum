import {
  connectGoogleAccountService, createGoogleAccount, disconnectGoogleAccount, listGoogleAccounts,
  saveGoogleAccountClient, setGoogleAccountCapability, type GoogleAccountCall,
} from "./connectors.js";
import { changeGoogleHomeLook } from "./homeConnected.js";
import { googleAccountGrantsStatus, grantGoogleAccountConnection, updateGoogleAccountGrant } from "./connectionGrants.js";

/** Route contract for the actual Connections account panel, registered by the daemon-app lane.
 * Each handler independently requires managed, current-workspace, explicit owner transport.
 */
type AccountRoute = readonly ["GET" | "POST" | "PUT", string, (call: GoogleAccountCall) => unknown];
const root = "/api/connectors/google/accounts";
export const GOOGLE_ACCOUNT_ROUTES: readonly AccountRoute[] = [
  ["GET", root, listGoogleAccounts],
  ["POST", root, createGoogleAccount],
  ["PUT", root + "/:accountId/client", saveGoogleAccountClient],
  ["POST", root + "/:accountId/connect", connectGoogleAccountService],
  ["POST", root + "/:accountId/services/:serviceId/capabilities", setGoogleAccountCapability],
  ["POST", root + "/:accountId/services/:serviceId/home", changeGoogleHomeLook],
  ["POST", root + "/:accountId/disconnect", disconnectGoogleAccount],
  ["GET", root + "/:accountId/grants", googleAccountGrantsStatus],
  ["POST", root + "/:accountId/grants", grantGoogleAccountConnection],
  ["POST", root + "/:accountId/grants/:grantId", updateGoogleAccountGrant],
];
