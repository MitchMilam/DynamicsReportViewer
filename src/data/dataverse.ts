// Dataverse Web API access as the signed-in user. The page is served from
// the org's own origin as a web resource, so same-origin fetch carries the
// user's session; inside the app Xrm also gives us the client URL and user.

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface UserInfo {
  id: string;
  name: string;
  domainName?: string;
  languageId: number;
  culture: string;
  timeZoneName: string;
}

export function getXrm(): any | null {
  const candidates: any[] = [];
  try {
    candidates.push((window as any).Xrm);
  } catch {
    /* ignore */
  }
  try {
    candidates.push((window.parent as any)?.Xrm);
  } catch {
    /* cross-origin parent */
  }
  try {
    candidates.push((window.opener as any)?.Xrm);
  } catch {
    /* cross-origin opener */
  }
  return candidates.find((x) => x?.Utility?.getGlobalContext) ?? null;
}

export function clientUrl(): string {
  const xrm = getXrm();
  try {
    const url = xrm?.Utility?.getGlobalContext?.().getClientUrl?.();
    if (url) return String(url).replace(/\/+$/, "");
  } catch {
    /* ignore */
  }
  // Web resources live at <org>/WebResources/... (on-premises: <server>/<org>/WebResources/...)
  const p = window.location.pathname;
  const i = p.toLowerCase().indexOf("/webresources/");
  if (i > 0) return window.location.origin + p.slice(0, i);
  const j = p.toLowerCase().indexOf("/%7b"); // /{version}/WebResources
  if (j > 0) return window.location.origin + p.slice(0, j);
  return window.location.origin;
}

export class DataverseError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

export class Dataverse {
  readonly base: string;
  private metaCache = new Map<string, Promise<EntityMeta>>();

  constructor(base?: string) {
    this.base = (base ?? clientUrl()) + "/api/data/v9.2/";
  }

  async get(path: string, extraHeaders: Record<string, string> = {}): Promise<any> {
    const res = await fetch(this.base + path, {
      method: "GET",
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        "OData-MaxVersion": "4.0",
        "OData-Version": "4.0",
        Prefer: 'odata.include-annotations="*"',
        ...extraHeaders,
      },
    });
    if (!res.ok) {
      let msg = `${res.status} ${res.statusText}`;
      try {
        const body = await res.json();
        msg = body?.error?.message ?? msg;
      } catch {
        /* not json */
      }
      throw new DataverseError(msg, res.status);
    }
    return res.status === 204 ? null : res.json();
  }

  entityMeta(logicalName: string): Promise<EntityMeta> {
    const key = logicalName.toLowerCase();
    let p = this.metaCache.get(key);
    if (!p) {
      p = this.get(`EntityDefinitions(LogicalName='${encodeURIComponent(key)}')?$select=LogicalName,EntitySetName,PrimaryIdAttribute,PrimaryNameAttribute,ObjectTypeCode,DisplayName,DisplayCollectionName`).then(toMeta);
      this.metaCache.set(key, p);
    }
    return p;
  }

  async entityMetaByTypeCode(code: number): Promise<EntityMeta> {
    const r = await this.get(`EntityDefinitions?$select=LogicalName,EntitySetName,PrimaryIdAttribute,PrimaryNameAttribute,ObjectTypeCode,DisplayName,DisplayCollectionName&$filter=ObjectTypeCode eq ${code}`);
    const e = r?.value?.[0];
    if (!e) throw new Error(`No table has the type code ${code}.`);
    const meta = toMeta(e);
    this.metaCache.set(meta.logicalName, Promise.resolve(meta));
    return meta;
  }

  async user(): Promise<UserInfo> {
    const xrm = getXrm();
    let id = "";
    let name = "";
    let languageId = 1033;
    try {
      const s = xrm?.Utility?.getGlobalContext?.().userSettings;
      if (s) {
        id = String(s.userId ?? "").replace(/[{}]/g, "").toLowerCase();
        name = s.userName ?? "";
        languageId = s.languageId ?? 1033;
      }
    } catch {
      /* ignore */
    }
    if (!id) {
      const who = await this.get("WhoAmI");
      id = String(who.UserId).toLowerCase();
    }
    let culture = navigator.language || "en-US";
    let domainName: string | undefined;
    try {
      const [u, settings] = await Promise.all([
        this.get(`systemusers(${id})?$select=fullname,domainname`),
        this.get(`usersettingscollection(${id})?$select=localeid,uilanguageid`).catch(() => null),
      ]);
      name = u.fullname ?? name;
      domainName = u.domainname;
      if (settings?.localeid) culture = LCID[settings.localeid] ?? culture;
      if (settings?.uilanguageid) languageId = settings.uilanguageid;
    } catch {
      /* keep what we have */
    }
    return { id, name, domainName, languageId, culture, timeZoneName: Intl.DateTimeFormat().resolvedOptions().timeZone };
  }
}

export interface EntityMeta {
  logicalName: string;
  entitySetName: string;
  primaryId: string;
  primaryName: string;
  typeCode: number;
  displayName: string;
  displayCollectionName: string;
}

function toMeta(e: any): EntityMeta {
  return {
    logicalName: e.LogicalName,
    entitySetName: e.EntitySetName,
    primaryId: e.PrimaryIdAttribute,
    primaryName: e.PrimaryNameAttribute,
    typeCode: e.ObjectTypeCode,
    displayName: e.DisplayName?.UserLocalizedLabel?.Label ?? e.LogicalName,
    displayCollectionName: e.DisplayCollectionName?.UserLocalizedLabel?.Label ?? e.LogicalName,
  };
}

export const LCID: Record<number, string> = {
  1033: "en-US",
  2057: "en-GB",
  4105: "en-CA",
  3081: "en-AU",
  5129: "en-NZ",
  16393: "en-IN",
  7177: "en-ZA",
  1036: "fr-FR",
  3084: "fr-CA",
  2060: "fr-BE",
  4108: "fr-CH",
  1031: "de-DE",
  3079: "de-AT",
  2055: "de-CH",
  3082: "es-ES",
  2058: "es-MX",
  1040: "it-IT",
  1043: "nl-NL",
  2067: "nl-BE",
  1046: "pt-BR",
  2070: "pt-PT",
  1041: "ja-JP",
  1042: "ko-KR",
  2052: "zh-CN",
  1028: "zh-TW",
  1049: "ru-RU",
  1045: "pl-PL",
  1053: "sv-SE",
  1030: "da-DK",
  1044: "nb-NO",
  1035: "fi-FI",
  1029: "cs-CZ",
  1038: "hu-HU",
  1055: "tr-TR",
};
