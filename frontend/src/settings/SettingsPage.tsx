import { useEffect, useState } from "react";
import { useLocation, useOutletContext } from "react-router";
import { useApiQuery } from "../api/query";
import type { FrameActions } from "../app/Layout";
import { ADDONS_PATH } from "../addons/addons";
import { PATHS, SETTINGS_IDS, chosenStart, maySetUp, pyramidPath, saveStart, startChoices, type SettingsGroup } from "../app/navigation";
import { THEME_CHOICES, THEME_LABELS, applyTheme, readTheme, type ThemeChoice } from "../design/theme";
import { isComputer } from "../design/size";
import { APP_VERSION } from "../feedback/version";
import { companyForm, missingCompanyFields, type CompanyDetails } from "../office/companyDetails";
import { canManageFeedback, canViewAuditLog, can } from "../shared/roles";
import { SCAN_SOUND_KEY, SCAN_VIBRATION_KEY, scanFeedback } from "../shared/scanFeedback";
import { browserStorage, readFlag, writeFlag } from "../shared/storage";
import type { AppUser } from "../shared/types";
import { BLIND_DEFAULT_KEY, HIDE_EXPECTED_KEY, QUICK_SCAN_KEY } from "../warehouse/stockCounts";
import AccountSettings from "./AccountSettings";
import OfflineRow from "./OfflineRow";
import SettingsFrame from "./SettingsFrame";
import SizeSettings from "./SizeSettings";
import { SITE_LINKS, SITE_URL } from "./groups";
import { ChoiceRow, Group, InfoRow, OpenRow, SwitchRow } from "./rows";

type Props = {
  currentUser: AppUser;
  // The groups the role has (navigation.ts, settingsGroups).
  groups: SettingsGroup[];
};

/** An on/off choice kept on this device. */
function DeviceSwitch({ storageKey, fallback, label, hint, onTurnedOn }: { storageKey: string; fallback: boolean; label: string; hint: string; onTurnedOn?: () => void }) {
  const [on, setOn] = useState(() => readFlag(browserStorage(), storageKey, fallback));
  return (
    <SwitchRow
      label={label}
      hint={hint}
      on={on}
      onChange={(next) => {
        writeFlag(browserStorage(), storageKey, next, fallback);
        setOn(next);
        if (next) onTurnedOn?.();
      }}
    />
  );
}

function AppGroup({ role }: { role: AppUser["role"] }) {
  const [theme, setTheme] = useState<ThemeChoice>(() => readTheme());
  const [start, setStart] = useState(() => chosenStart(role, browserStorage()));
  const choices = startChoices(role);
  const scans = can(role, "work_on_jobs") || can(role, "count_stock");
  return (
    <Group group="app" hint="Sparas på den här enheten, så telefonen och datorn kan se olika ut.">
      <ChoiceRow
        label="Färger"
        value={theme}
        options={THEME_CHOICES.map((choice) => ({ value: choice, label: THEME_LABELS[choice] }))}
        onChange={(next) => {
          applyTheme(next as ThemeChoice);
          setTheme(next as ThemeChoice);
        }}
      />
      {isComputer() && <SizeSettings />}
      {choices.length > 1 && (
        <ChoiceRow
          label="Startsida"
          hint="Sidan som visas när du öppnar appen"
          value={start}
          options={choices.map((choice) => ({ value: choice.path, label: choice.label }))}
          onChange={(path) => {
            saveStart(role, path, browserStorage());
            setStart(path);
          }}
        />
      )}
      {scans && (
        <>
          <DeviceSwitch storageKey={SCAN_SOUND_KEY} fallback label="Ljud när du skannar" hint="Ett pip när koden hittas, två när den inte gör det" onTurnedOn={() => scanFeedback(true)} />
          {!isComputer() && (
            <DeviceSwitch storageKey={SCAN_VIBRATION_KEY} fallback label="Vibrera när du skannar" hint="Fungerar inte på iPhone" onTurnedOn={() => scanFeedback(true)} />
          )}
        </>
      )}
      <OfflineRow />
    </Group>
  );
}

function CompanyGroup() {
  const details = useApiQuery<CompanyDetails>("/workshop/company-details").data;
  const missing = details ? missingCompanyFields(companyForm(details)) : 0;
  return (
    <Group group="company" hint="Det som står på era servicerapporter och fakturaunderlag.">
      <OpenRow
        to={PATHS.company}
        label={details?.legal_name || "Företagets uppgifter"}
        hint={
          <>
            Logga, organisationsnummer, moms, F-skatt, bankgiro, adress och betalningsvillkor
            {missing > 0 && <small className="warn"> · {missing === 1 ? "1 uppgift saknas" : `${missing} uppgifter saknas`}</small>}
          </>
        }
      />
      <OpenRow to={ADDONS_PATH} label="Tillägg" hint="Frivilliga funktioner som är avstängda tills ni slår på dem" />
    </Group>
  );
}

function UsersGroup() {
  const users = useApiQuery<AppUser[]>("/users").data;
  const active = users?.filter((user) => user.is_active).length;
  return (
    <Group group="users" hint="Vilka som kan logga in, och vad var och en får göra.">
      <OpenRow to={PATHS.users} label="Hantera användare" hint={active === undefined ? "Lägg till, byt roll eller inaktivera" : `${active} aktiva. Lägg till, byt roll eller inaktivera`} />
    </Group>
  );
}

const AI_MODES: Record<string, string> = {
  ollama: "En språkmodell på er egen server formulerar svaren.",
  openai: "En språkmodell hos en ansluten tjänst formulerar svaren.",
  none: "Ingen språkmodell. Svaren är färdiga sammanställningar av era siffror.",
};

function AiGroup({ workshop }: { workshop: boolean }) {
  const status = useApiQuery<{ provider: string }>(workshop ? "/assistant/status" : null);
  return (
    <Group group="ai" hint="Vad assistenten använder, och vilka uppgifter den får se.">
      {workshop && (
        <InfoRow
          label="AI-läge"
          hint={status.data ? (AI_MODES[status.data.provider] ?? "Okänt läge.") : status.error ? "Kunde inte hämtas just nu." : "Hämtar..."}
        />
      )}
      <InfoRow
        label="Vem som får använda AI"
        hint="Alla utom läsare. Assistenten visar bara det rollen redan får se, och ändrar inget förrän någon godkänner förslaget."
      />
      <OpenRow to={PATHS.documents} label="Manualer och dokument" hint="Kunskapsbasen som AI:n kan läsa" />
      <OpenRow href={`${SITE_URL}/dataskydd/`} label="Så skyddas kunddata" hint="Siffror räknas av systemet, inte av AI. Läs om GDPR och PUB-avtal." />
    </Group>
  );
}

// Inställningar: every group on one page, from the top. The list on a
// computer and an address with #lager scroll to a group.
function SettingsPage({ currentUser, groups }: Props) {
  const { role } = currentUser;
  const actions = useOutletContext<FrameActions>();
  const { hash, key } = useLocation();
  const has = (group: SettingsGroup) => groups.includes(group);
  const chosen = groups.find((group) => `#${SETTINGS_IDS[group]}` === hash) ?? "account";

  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView({ block: "start" });
  }, [hash, key]);

  return (
    <SettingsFrame groups={groups} open={chosen}>
      <Group group="account" hint="Dina egna uppgifter. Bara du ändrar dem.">
        <AccountSettings email={currentUser.email} role={role} onLogout={actions.logout} />
      </Group>

      <AppGroup role={role} />
      {has("company") && <CompanyGroup />}
      {has("users") && <UsersGroup />}

      {has("stock") && (
        <Group group="stock" hint="Hur du räknar och skannar. Sparas på den här enheten.">
          <DeviceSwitch storageKey={BLIND_DEFAULT_KEY} fallback={false} label="Blindräkning som standard" hint="När du startar en inventering är blindräkning redan ikryssad. Den som räknar ser då inte saldot." />
          <DeviceSwitch storageKey={HIDE_EXPECTED_KEY} fallback={false} label="Dölj saldot när jag räknar" hint="Gäller bara dig, även när inventeringen inte är blind" />
          <DeviceSwitch storageKey={QUICK_SCAN_KEY} fallback={false} label="Snabbläge: varje skanning är en till" hint="Av: du skriver antalet efter skanningen" />
          {!has("billing") && maySetUp(role) && <OpenRow to={PATHS.setup} label="Import och integrationer" hint="Läs in artiklar från Winbas, Pyramid, Excel eller CSV, och se historiken" />}
        </Group>
      )}

      {has("billing") && (
        <Group group="billing" hint="Vad ni tar betalt, och hur underlagen når ert affärssystem.">
          <OpenRow to={PATHS.prices} label="Priser och kampanjer" hint="Timpris, restid, moms, servicebil, påslag och rabatter" />
          <OpenRow to={PATHS.serviceTemplates} label="Servicemallar" hint="Material, tid och kontrollpunkter för oljebyte, årsservice och andra vanliga jobb" />
          <OpenRow to={pyramidPath("settings")} label="Filen till affärssystemet" hint="Vilka kolumner Pyramid eller ett annat system får, som CSV eller XML" />
          {maySetUp(role) && <OpenRow to={PATHS.setup} label="Import och integrationer" hint="Läs in artiklar, kunder och maskiner från Winbas, Pyramid, Excel eller CSV" />}
          <InfoRow label="Kontroll före fakturering" hint="Alltid på: varnar för material som verkar glömt, många timmar utan material, rader på 0 kr, låg marginal och färre timmar än klockan visade." />
        </Group>
      )}

      {has("ai") && <AiGroup workshop={has("billing")} />}

      <Group
        group="system"
        title={canViewAuditLog(role) ? undefined : "Hjälp"}
        hint={canViewAuditLog(role) ? "Vem som har ändrat vad, och kontakt med utvecklaren." : "Kontakt med utvecklaren."}
      >
        {canViewAuditLog(role) && (
          <OpenRow to={PATHS.audit} label="Ändringslogg" hint="Vem som ändrade priser, användare och underlag, och när" />
        )}
        {canManageFeedback(role) && <OpenRow to={PATHS.feedback} label="Rapporterade problem" hint="Det som användarna har skickat" />}
        {canViewAuditLog(role) && (
          <InfoRow label="Så stora filer går bra" hint="Listor som läses in från fil: 50 MB. Dokument till kunskapsbasen: 20 MB. Bilder: 15 MB." />
        )}
        <OpenRow onClick={actions.reportProblem} label="Rapportera ett problem" hint="Berätta vad som krånglar eller vad du önskar" />
      </Group>

      <Group group="about" hint="Villkor och kontakt. Sidorna öppnas på havra.se.">
        {SITE_LINKS.map((link) => (
          <OpenRow key={link.path} href={`${SITE_URL}/${link.path}`} label={link.label} hint={link.hint} />
        ))}
        <InfoRow label="Appversion" hint={APP_VERSION} />
      </Group>
    </SettingsFrame>
  );
}

export default SettingsPage;
