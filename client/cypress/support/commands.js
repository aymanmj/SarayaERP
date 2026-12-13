const ALL_FEATURES = [
  "LAB",
  "RADIOLOGY",
  "PHARMACY",
  "RECEPTION",
  "BILLING",
  "CDSS_ENGINE",
  "FHIR_INTEGRATION",
  "API_GATEWAY",
  "ADVANCED_ANALYTICS",
  "TELEMETRY",
  "HR",
  "ASSETS",
  "ACCOUNTS",
  "OBGYN",
  "INSURANCE_INTEGRATION",
  "PAYMENT_GATEWAY",
];

const defaultUser = {
  id: 1,
  fullName: "Cypress Test User",
  username: "cypress.admin",
  hospitalId: 1,
  roles: ["ADMIN"],
  permissions: [
    "admissions:manage",
    "cashier:manage",
    "billing:invoice:cancel",
    "pharmacy:manage",
    "nursing:manage",
    "insurance:claims:manage",
  ],
};

const defaultLicense = {
  isValid: true,
  machineId: "cypress-machine",
  hospitalName: "Saraya Test Hospital",
  plan: "ENTERPRISE",
  maxUsers: 500,
  modules: ALL_FEATURES,
};

const defaultFeatures = {
  edition: "ENTERPRISE",
  features: ALL_FEATURES,
};

Cypress.Commands.add("getByTestId", (testId, ...args) => {
  return cy.get(`[data-testid="${testId}"]`, ...args);
});

Cypress.Commands.add("visitAuthenticated", (path, options = {}) => {
  const user = { ...defaultUser, ...(options.user || {}) };
  const license = { ...defaultLicense, ...(options.license || {}) };
  const features = { ...defaultFeatures, ...(options.features || {}) };

  cy.intercept("GET", "**/api/license/status*", {
    statusCode: 200,
    body: license,
  }).as("licenseStatus");

  cy.intercept("GET", "**/api/license/features*", {
    statusCode: 200,
    body: features,
  }).as("licenseFeatures");

  cy.visit(path, {
    onBeforeLoad(win) {
      win.localStorage.setItem("auth_status", "true");
      win.localStorage.setItem("user_info", JSON.stringify(user));
      win.localStorage.setItem("auth_token", "cypress-token");

      if (typeof options.onBeforeLoad === "function") {
        options.onBeforeLoad(win);
      }
    },
  });

  cy.wait(["@licenseStatus", "@licenseFeatures"]);
});
