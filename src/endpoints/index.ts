import { assetEndpoints } from "./assets";
import { dataEndpoints } from "./data";
import { directoryEndpoints } from "./directory";
import { dropEndpoints } from "./drops";
import { geoEndpoints } from "./geo";
import { layoutEndpoints } from "./layout";
import { pageEndpoints } from "./pages";
import { privacyEndpoints } from "./privacy";
import { redirectEndpoints } from "./redirects";
import { siteEndpoints } from "./site";
import { transferEndpoints } from "./transfer";

// Every endpoint, by the subsystem that defines it. The groups are the files, so the reference at
// /docs/tools is navigated the way the code is laid out and no list of tools is kept anywhere.
export const ENDPOINT_GROUPS = {
  Pages: { ...pageEndpoints, ...directoryEndpoints },
  Data: dataEndpoints,
  Assets: { ...assetEndpoints, ...dropEndpoints },
  Transfers: transferEndpoints,
  Privacy: privacyEndpoints,
  Maps: geoEndpoints,
  Redirects: redirectEndpoints,
  Site: siteEndpoints,
  Layout: layoutEndpoints,
};

export const endpoints = {
  ...siteEndpoints,
  ...pageEndpoints,
  ...directoryEndpoints,
  ...dataEndpoints,
  ...assetEndpoints,
  ...dropEndpoints,
  ...transferEndpoints,
  ...privacyEndpoints,
  ...geoEndpoints,
  ...redirectEndpoints,
  ...layoutEndpoints,
};
