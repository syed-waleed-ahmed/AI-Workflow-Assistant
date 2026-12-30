import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { axe } from "@/test/axe";
import { connection, problem, serveBuilder, showStep } from "@/test/builder";
import { definition } from "@/test/workflow-fixtures";

const steps = definition.steps ?? [];

const slack = connection("slack", { name: "Sales channel", summary: "#sales" });
const hook = connection("webhook", { name: "Ops hook", summary: "hooks.example.com" });
const mail = connection("email", { name: "Team mail", summary: "team@example.com" });
const files = connection("http", { name: "Reports server", summary: "reports.example.com" });

const optionsOf = (select: HTMLElement) =>
  within(select)
    .getAllByRole("option")
    .map((option) => option.textContent);

const sendTo = () => screen.getByRole("combobox", { name: "Send to" });
const connections = () => screen.getByRole("combobox", { name: "Connection" });

describe("a step that sends a message", () => {
  it("sends to Slack, a webhook or an email address through a connection of that kind", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    served.state.connections = [slack, hook, mail, files];
    const view = showStep(steps, "notify");

    expect(optionsOf(sendTo())).toEqual(["Slack channel", "Webhook", "Email"]);
    expect(sendTo()).toHaveValue("webhook");
    await within(connections()).findByRole("option", { name: "Ops hook (hooks.example.com)" });
    expect(optionsOf(connections())).toEqual([
      "Choose a connection",
      "Ops hook (hooks.example.com)",
    ]);
    expect(connections()).toHaveAccessibleDescription(
      "Where it leads and how to sign in is kept in the connection. Connections",
    );
    await user.selectOptions(connections(), "Ops hook (hooks.example.com)");
    expect(view.config()).toEqual({
      channel: "webhook",
      message: "Revenue fell.",
      connection_id: hook.id,
    });

    // The same message on another channel. Its connection is another one, so it is chosen again.
    await user.selectOptions(sendTo(), "Slack channel");
    expect(view.config()).toEqual({
      channel: "slack",
      connection_id: null,
      message: "Revenue fell.",
    });
    expect(optionsOf(connections())).toEqual(["Choose a connection", "Sales channel (#sales)"]);
    expect(screen.queryByRole("textbox", { name: "Subject" })).not.toBeInTheDocument();
  });

  it("has a subject when it is an email, with values of earlier steps in it", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    served.state.connections = [mail];
    const view = showStep(steps, "notify");

    await user.selectOptions(sendTo(), "Email");
    expect(view.config()).toEqual({
      channel: "email",
      connection_id: null,
      message: "Revenue fell.",
      subject: "",
    });
    const subject = screen.getByRole("textbox", { name: "Subject" });
    expect(subject).toHaveAccessibleDescription("Empty: the name of this step.");
    await user.type(subject, "Revenue alert: ");
    expect(view.fields.at(-1)).toBe("config.subject");

    const [inSubject] = screen.getAllByRole("button", { name: "Insert a value" });
    if (!inSubject) throw new Error("The subject offers no values");
    await user.click(inSubject);
    const dialog = await screen.findByRole("dialog", { name: "Choose a value" });
    await user.click(within(dialog).getByRole("option", { name: /^Answer of the condition/ }));
    await user.selectOptions(connections(), "Team mail (team@example.com)");

    expect(view.config()).toEqual({
      channel: "email",
      connection_id: mail.id,
      message: "Revenue fell.",
      subject: "Revenue alert: {{ big_drop.values.result }}",
    });
    expect(
      within(screen.getByRole("list", { name: "Values in: Subject" })).getByRole("listitem"),
    ).toHaveTextContent("{{ big_drop.values.result }} is Big drop: Answer of the condition");

    // A webhook has no subject, so none is kept.
    await user.selectOptions(sendTo(), "Webhook");
    expect(view.config()).toEqual({
      channel: "webhook",
      connection_id: null,
      message: "Revenue fell.",
    });
  });

  it("says where to add a connection when there is none of the kind", async () => {
    const user = userEvent.setup();
    const served = serveBuilder();
    served.state.connections = [files];
    showStep(steps, "notify");

    expect(await screen.findByText(/You have no webhook connection yet\./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Add one under Connections" })).toHaveAttribute(
      "href",
      "/app/connections",
    );
    await user.selectOptions(sendTo(), "Slack channel");
    expect(screen.getByText(/You have no Slack connection yet\./)).toBeInTheDocument();
    await user.selectOptions(sendTo(), "Email");
    expect(screen.getByText(/You have no email connection yet\./)).toBeInTheDocument();
  });

  it("says that a test sends nothing, and shows a problem at its setting", async () => {
    serveBuilder();
    const { container } = showStep(steps, "notify", {
      problems: {
        errors: [
          problem(
            "notify",
            "config.connection_id",
            "Choose the webhook connection of 'Notify'.",
            "missing_connection",
          ),
          problem("notify", "config.message", "The value 'sales.values.x' is not known."),
        ],
      },
    });

    expect(connections()).toBeInvalid();
    expect(connections()).toHaveAccessibleDescription(
      /Problem: Choose the webhook connection of 'Notify'\.$/,
    );
    const message = screen.getByRole("textbox", { name: "Message" });
    expect(message).toBeInvalid();
    expect(message).toHaveAccessibleDescription(
      "A test shows this message with its values filled in and sends nothing. Problem: The value 'sales.values.x' is not known.",
    );
    expect(sendTo()).not.toBeInvalid();
    await screen.findByText(/You have no webhook connection yet\./);
    expect(await axe(container)).toHaveNoViolations();
  });
});
