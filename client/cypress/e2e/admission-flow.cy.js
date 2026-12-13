/// <reference types="cypress" />

describe("Admission workflow", () => {
  it("admits a patient into an available bed", () => {
    cy.intercept("GET", "**/api/beds/tree*", {
      statusCode: 200,
      body: [
        {
          id: 1,
          name: "Ward A",
          type: "GENERAL",
          gender: "MALE",
          rooms: [
            {
              id: 10,
              roomNumber: "101",
              beds: [
                { id: 100, bedNumber: "B-01", status: "AVAILABLE" },
                { id: 101, bedNumber: "B-02", status: "OCCUPIED" },
              ],
            },
          ],
        },
      ],
    }).as("loadBeds");

    cy.intercept("GET", "**/api/patients?limit=1000*", {
      statusCode: 200,
      body: {
        items: [{ id: 501, fullName: "Ahmed Ali", mrn: "MRN-501" }],
        meta: { total: 1 },
      },
    }).as("loadPatients");

    cy.intercept("GET", "**/api/users/doctors-list*", {
      statusCode: 200,
      body: [{ id: 77, fullName: "Dr. Fatima", departmentId: 12 }],
    }).as("loadDoctors");

    cy.intercept("POST", "**/api/admissions", (req) => {
      expect(req.body).to.deep.equal({
        patientId: 501,
        bedId: 100,
        admittingDoctorId: 77,
        primaryPhysicianId: 77,
        departmentId: 12,
        admissionType: "ELECTIVE",
        priority: "MEDIUM",
        admissionReason: "دخول إيواء عبر نظام الإيواء",
        primaryDiagnosis: "",
        isEmergency: false,
        isolationRequired: false,
        isolationType: "NONE",
      });

      req.reply({
        statusCode: 201,
        body: { id: 9001 },
      });
    }).as("createAdmission");

    cy.on("window:confirm", () => true);

    cy.visitAuthenticated("/admissions");
    cy.wait(["@loadBeds", "@loadPatients", "@loadDoctors"]);

    cy.getByTestId("admissions-page").should("be.visible");
    // Step 1: Patient search & selection
    cy.getByTestId("admission-patient-search").type("Ahmed");
    cy.getByTestId("admission-patient-option-501").click();
    cy.getByTestId("admission-wizard-next").click();

    // Step 2: Medical team selection
    cy.getByTestId("admission-doctor-select").select("77");
    cy.getByTestId("admission-primary-physician-select").select("77");
    cy.getByTestId("admission-wizard-next").click();

    // Step 3: Ward & available bed selection
    cy.getByTestId("admission-ward-1").click();
    cy.getByTestId("bed-card-100").click();
    cy.getByTestId("admission-wizard-next").click();

    // Step 4: Review & confirm admission
    cy.getByTestId("submit-admission").click();

    cy.wait("@createAdmission");
    cy.contains("تم الدخول بنجاح.").should("be.visible");
  });
});
