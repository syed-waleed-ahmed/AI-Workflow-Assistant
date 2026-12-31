import { TextLink } from "@/components/common/links";
import { PageContainer, PageHeader } from "@/components/common/page-header";
import { DeleteAccount } from "./delete-account";
import { PasswordForm } from "./password-form";
import { ProfileSettings } from "./profile-settings";
import { SettingsSection } from "./settings-section";
import { ThemePicker } from "./theme-picker";
import { UsageMeters, UsageTotals } from "./usage-meters";

export function SettingsView() {
  return (
    <PageContainer className="max-w-5xl gap-8">
      <PageHeader title="Settings" description="Your profile, sign-in, appearance and data." />

      <SettingsSection
        id="settings-profile"
        title="Profile"
        description="How you appear in the app."
      >
        <ProfileSettings />
      </SettingsSection>

      <SettingsSection
        id="settings-password"
        title="Password"
        description="Changing your password signs out your other sessions. This one stays signed in."
      >
        <PasswordForm />
      </SettingsSection>

      <SettingsSection
        id="settings-appearance"
        title="Appearance"
        description="Choose a theme, or follow your system setting."
      >
        <ThemePicker />
      </SettingsSection>

      <SettingsSection
        id="settings-usage"
        title="Usage"
        description="Your account limits. Analyses are counted over the last 24 hours."
      >
        <UsageMeters />
        <UsageTotals />
        <p className="mt-4 text-sm leading-6 text-muted-foreground">
          <TextLink href="/app/usage">See what you used day by day</TextLink>: analyses, requests to
          the AI model and tokens.
        </p>
      </SettingsSection>

      <SettingsSection
        id="settings-data"
        title="Your data"
        description="Datasets, analyses and reports are private to your account. You can delete any of them at any time."
      >
        <ul className="max-w-prose space-y-2 text-sm leading-6 text-muted-foreground">
          <li>
            On <TextLink href="/app/datasets">Datasets</TextLink>, delete an uploaded file and its
            profile. Reports already produced from it are kept.
          </li>
          <li>
            On <TextLink href="/app/analyses">Analyses</TextLink>, export a report as Markdown, PDF
            or Excel, or delete a conversation together with the reports it produced.
          </li>
        </ul>
      </SettingsSection>

      <SettingsSection
        danger
        id="settings-delete"
        title="Delete account"
        description="Permanently delete your account and everything stored in it. There is no way to recover it."
      >
        <DeleteAccount />
      </SettingsSection>
    </PageContainer>
  );
}
