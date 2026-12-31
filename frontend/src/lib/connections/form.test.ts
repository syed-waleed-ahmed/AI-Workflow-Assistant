import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api/client";
import {
  addressesOf,
  detailsOf,
  emptyValues,
  fieldOf,
  fieldsOf,
  isAllowedPort,
  isPort,
  refusalOf,
  type ConnectionValues,
} from "./form";

const typed = (
  kind: Parameters<typeof emptyValues>[0],
  values: Partial<ConnectionValues>,
): ConnectionValues => ({ ...emptyValues(kind), ...values });

function refused(details: { field: string; message: string }[]): ApiError {
  const message = details.length === 1 ? details[0]!.message : "The request is not valid.";
  return new ApiError(422, "validation_error", message, { details });
}

describe("emptyValues", () => {
  it("starts with the usual port of the kind, an encrypted database and nothing else", () => {
    expect(emptyValues("http")).toMatchObject({ port: "443", login: "bearer" });
    expect(emptyValues("postgresql")).toMatchObject({ port: "5432", tls: "encrypted" });
    const texts = Object.entries(emptyValues("webhook", "Orders"))
      .filter(([field]) => !["name", "port", "login", "tls"].includes(field))
      .map(([, value]) => value);
    expect(new Set(texts)).toEqual(new Set([""]));
    expect(emptyValues("webhook", "Orders").name).toBe("Orders");
  });
});

describe("detailsOf", () => {
  it("sends a database with its port as a number and the password exactly as typed", () => {
    expect(
      detailsOf(
        "postgresql",
        typed("postgresql", {
          host: " db.example.com ",
          port: "6432",
          database: " shop ",
          user: " reader ",
          password: " two  spaces ",
          tls: "verified",
        }),
      ),
    ).toEqual({
      kind: "postgresql",
      host: "db.example.com",
      port: 6432,
      database: "shop",
      user: "reader",
      password: " two  spaces ",
      tls: "verified",
    });
  });

  it("sends the sign-in that was chosen for a website, and none of the others", () => {
    const values = typed("http", {
      host: "files.example.com",
      token: "made-up-token",
      user: " ann ",
      password: "made-up-password",
      header_name: " X-API-Key ",
      header_value: "made-up-value",
    });
    expect(detailsOf("http", values)).toEqual({
      kind: "http",
      host: "files.example.com",
      port: 443,
      login: { type: "bearer", token: "made-up-token" },
    });
    expect(detailsOf("http", { ...values, login: "basic" })).toMatchObject({
      login: { type: "basic", user: "ann", password: "made-up-password" },
    });
    expect(detailsOf("http", { ...values, login: "header" })).toMatchObject({
      login: { type: "header", name: "X-API-Key", value: "made-up-value" },
    });
  });

  it("leaves an empty signing secret out, so that the server makes one", () => {
    const url = "https://hooks.example.com/in/made-up";
    expect(detailsOf("webhook", typed("webhook", { url, signing_secret: "  " }))).toEqual({
      kind: "webhook",
      url,
    });
    expect(
      detailsOf("webhook", typed("webhook", { url, signing_secret: "made-up-secret-of-mine" })),
    ).toEqual({ kind: "webhook", url, signing_secret: "made-up-secret-of-mine" });
  });

  it("sends Slack and email with what belongs to them", () => {
    expect(
      detailsOf(
        "slack",
        typed("slack", { url: "https://hooks.slack.com/services/T0/B0/x", label: " #sales " }),
      ),
    ).toEqual({ kind: "slack", url: "https://hooks.slack.com/services/T0/B0/x", label: "#sales" });
    expect(
      detailsOf(
        "email",
        typed("email", {
          api_key: "re_made_up",
          sender: " reports@example.com ",
          recipients: "ann@example.com, bob@example.com\ncy@example.com;",
        }),
      ),
    ).toEqual({
      kind: "email",
      api_key: "re_made_up",
      sender: "reports@example.com",
      recipients: ["ann@example.com", "bob@example.com", "cy@example.com"],
    });
  });
});

describe("addressesOf", () => {
  it("takes lines, commas, semicolons and spaces as what separates addresses", () => {
    expect(addressesOf(" a@example.com,b@example.com ;\n\n c@example.com  d@example.com ")).toEqual(
      ["a@example.com", "b@example.com", "c@example.com", "d@example.com"],
    );
    expect(addressesOf("  \n ")).toEqual([]);
  });
});

describe("isAllowedPort", () => {
  it("takes 80, 443 and the ports from 1024, and none of the low ones", () => {
    for (const port of ["80", "443", "1024", " 5432 ", "65535"])
      expect(isAllowedPort(port)).toBe(true);
    for (const port of ["1", "22", "25", "81", "1023", "70000", "", "x"])
      expect(isAllowedPort(port)).toBe(false);
  });
});

describe("isPort", () => {
  it("accepts the numbers that a port can be", () => {
    for (const port of ["1", "443", " 5432 ", "65535"]) expect(isPort(port)).toBe(true);
    for (const port of ["", "0", "65536", "44a", "4.5", "-1", "1e3", "123456"]) {
      expect(isPort(port)).toBe(false);
    }
  });
});

describe("fieldsOf", () => {
  it("lists the fields of a kind, with those of the chosen sign-in for a website", () => {
    expect(fieldsOf("http", "bearer")).toEqual(["host", "port", "login", "token"]);
    expect(fieldsOf("http", "basic")).toEqual(["host", "port", "login", "user", "password"]);
    expect(fieldsOf("http", "header")).toEqual([
      "host",
      "port",
      "login",
      "header_name",
      "header_value",
    ]);
    expect(fieldsOf("postgresql", "bearer")).toEqual([
      "host",
      "port",
      "database",
      "user",
      "password",
      "tls",
    ]);
    expect(fieldsOf("slack", "bearer")).toEqual(["url", "label"]);
    expect(fieldsOf("webhook", "bearer")).toEqual(["url", "signing_secret"]);
    expect(fieldsOf("email", "bearer")).toEqual(["api_key", "sender", "recipients"]);
  });
});

describe("fieldOf", () => {
  it("finds the field for every place that the API names", () => {
    expect(fieldOf("name")).toBe("name");
    expect(fieldOf("details.postgresql.host")).toBe("host");
    expect(fieldOf("details.postgresql.tls")).toBe("tls");
    expect(fieldOf("details.http.port")).toBe("port");
    expect(fieldOf("details.http.login.bearer.token")).toBe("token");
    expect(fieldOf("details.http.login.basic.user")).toBe("user");
    expect(fieldOf("details.http.login.basic.password")).toBe("password");
    expect(fieldOf("details.http.login.header.name")).toBe("header_name");
    expect(fieldOf("details.http.login.header.value")).toBe("header_value");
    expect(fieldOf("details.slack.url")).toBe("url");
    expect(fieldOf("details.slack.label")).toBe("label");
    expect(fieldOf("details.webhook.signing_secret")).toBe("signing_secret");
    expect(fieldOf("details.email.api_key")).toBe("api_key");
    expect(fieldOf("details.email.sender")).toBe("sender");
    expect(fieldOf("details.email.recipients")).toBe("recipients");
    expect(fieldOf("details.email.recipients.0")).toBe("recipients");
  });

  it("knows no field for a place that no form shows", () => {
    for (const place of ["details", "details.http.login", "details.http.kind", "kind", ""]) {
      expect(fieldOf(place)).toBeNull();
    }
    // The name of a header is not the name of the connection.
    expect(fieldOf("details.http.name")).toBeNull();
  });
});

describe("refusalOf", () => {
  const shown = ["name", ...fieldsOf("postgresql", "bearer")] as const;

  it("puts each sentence at its field", () => {
    const refusal = refusalOf(
      refused([
        { field: "details.postgresql.host", message: "Type only the name of the server." },
        { field: "name", message: "Value should have at most 80 items after validation, not 81" },
      ]),
      shown,
      "The connection could not be saved.",
    );
    expect(refusal).toEqual({
      fields: {
        host: "Type only the name of the server.",
        name: "Value should have at most 80 items after validation, not 81",
      },
      general: null,
    });
  });

  it("puts a sentence above the form when its field is not on screen", () => {
    const refusal = refusalOf(
      refused([
        { field: "details.http.login.bearer.token", message: "The token contains spaces." },
        { field: "details", message: "Field required" },
        { field: "details.postgresql.port", message: "Input should be less than 65536" },
      ]),
      shown,
      "The connection could not be saved.",
    );
    expect(refusal.fields).toEqual({ port: "Input should be less than 65536" });
    expect(refusal.general).toBe("The token contains spaces. Field required");
  });

  it("says a sentence once, and keeps two about the same field", () => {
    const refusal = refusalOf(
      refused([
        { field: "details.postgresql.user", message: "First." },
        { field: "details.postgresql.user", message: "Second." },
        { field: "details.x", message: "Same." },
        { field: "details.y", message: "Same." },
      ]),
      shown,
      "The connection could not be saved.",
    );
    expect(refusal).toEqual({ fields: { user: "First. Second." }, general: "Same." });
  });

  it("gives the message of the API for everything else", () => {
    const limit = new ApiError(
      429,
      "connection_limit_reached",
      "You have reached the limit of 20 connections. Delete one to create another.",
    );
    expect(refusalOf(limit, shown, "The connection could not be saved.")).toEqual({
      fields: {},
      general: "You have reached the limit of 20 connections. Delete one to create another.",
    });
    // A validation error without places, as the API sends it for a body that is not JSON.
    expect(
      refusalOf(new ApiError(422, "validation_error", "The request is not valid."), shown, "x"),
    ).toEqual({ fields: {}, general: "The request is not valid." });
    expect(
      refusalOf(
        new ApiError(422, "validation_error", "The request is not valid.", {
          details: [null, "text", { field: 3, message: "no" }, { field: "name" }],
        }),
        shown,
        "x",
      ),
    ).toEqual({ fields: {}, general: "The request is not valid." });
  });

  it("falls back to a sentence of its own for an error that is not from the API", () => {
    expect(refusalOf(new Error("boom"), shown, "The connection could not be saved.")).toEqual({
      fields: {},
      general: "The connection could not be saved.",
    });
  });
});
