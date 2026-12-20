import { useEffect, useState } from "react";
import { useApiClient, useApiQuery } from "../api/query";

type CompanyMark = { logo_version: string | null; legal_name: string | null };

/** The company's logo (an object URL) and name for the menu, or nulls
 * when it has none or the role cannot see it. The details are a cached
 * query, so a new logo saved under Företaget shows here at once: every
 * change makes the open queries fetch again, and a new logo_version
 * fetches the picture. */
export function useCompanyLogo(enabled: boolean): { url: string | null; name: string | null } {
  const { request } = useApiClient();
  const details = useApiQuery<CompanyMark>(enabled ? "/workshop/company-details" : null).data;
  const version = details?.logo_version ?? null;
  const [logo, setLogo] = useState<{ version: string; url: string } | null>(null);

  useEffect(() => {
    if (!version) return;
    let cancelled = false;
    let url = "";
    request(`/workshop/company-logo?v=${encodeURIComponent(version)}`)
      .then((file) => {
        if (cancelled || !(file instanceof Blob)) return;
        url = URL.createObjectURL(file);
        setLogo({ version, url });
      })
      // No picture (offline, or removed meanwhile): the menu shows none.
      .catch(() => undefined);
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [version, request]);

  return { url: version && logo?.version === version ? logo.url : null, name: details?.legal_name ?? null };
}
