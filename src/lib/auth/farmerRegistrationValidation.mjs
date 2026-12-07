import { INDIA_DISTRICTS_BY_STATE } from "./indiaAdministrativeDivisions.mjs";

/**
 * @typedef {"name" | "phone" | "villageOrCity" | "state" | "district" | "pinCode"} FarmerRegistrationField
 * @typedef {"name_required" | "name_too_long" | "mobile_invalid" | "village_required" | "village_too_long" | "state_required" | "state_invalid" | "district_required" | "district_requires_state" | "district_invalid" | "pin_invalid"} FarmerRegistrationErrorCode
 * @typedef {Partial<Record<FarmerRegistrationField, FarmerRegistrationErrorCode>>} FarmerRegistrationErrors
 * @typedef {{name: string, phone: string, address: {villageOrCity: string, district: string, state: string, pinCode: string}}} ValidatedFarmerRegistration
 */

/** @param {unknown} value */
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param {unknown} value */
function textValue(value) {
  return typeof value === "string" ? value : "";
}

/** @param {string} value */
function characterCount(value) {
  return Array.from(value).length;
}

/**
 * @param {unknown} input
 * @returns {{errors: FarmerRegistrationErrors, value?: ValidatedFarmerRegistration}}
 */
export function validateFarmerRegistration(input) {
  const source = isRecord(input) ? input : {};
  const address = isRecord(source.address) ? source.address : {};
  const name = textValue(source.name).trim();
  const phone = textValue(source.phone);
  const villageOrCity = textValue(address.villageOrCity).trim();
  const district = textValue(address.district).trim();
  const state = textValue(address.state).trim();
  const pinCode = textValue(address.pinCode);
  /** @type {FarmerRegistrationErrors} */
  const errors = {};

  if (!name) errors.name = "name_required";
  else if (characterCount(name) > 120) errors.name = "name_too_long";

  if (!/^[6-9]\d{9}$/.test(phone)) errors.phone = "mobile_invalid";

  if (!villageOrCity) errors.villageOrCity = "village_required";
  else if (characterCount(villageOrCity) > 120) errors.villageOrCity = "village_too_long";

  const stateIsValid = Object.prototype.hasOwnProperty.call(INDIA_DISTRICTS_BY_STATE, state);
  if (!state) errors.state = "state_required";
  else if (!stateIsValid) errors.state = "state_invalid";

  if (!district) errors.district = "district_required";
  else if (!stateIsValid) errors.district = "district_requires_state";
  else {
    /** @type {keyof typeof INDIA_DISTRICTS_BY_STATE} */
    const selectedState = state;
    if (!INDIA_DISTRICTS_BY_STATE[selectedState].includes(district)) errors.district = "district_invalid";
  }

  if (!/^\d{6}$/.test(pinCode)) errors.pinCode = "pin_invalid";

  if (Object.keys(errors).length > 0) return { errors };

  return {
    errors,
    value: { name, phone, address: { villageOrCity, district, state, pinCode } },
  };
}

/** @param {FarmerRegistrationErrors} errors */
export function firstFarmerRegistrationError(errors) {
  return errors.name
    || errors.phone
    || errors.villageOrCity
    || errors.state
    || errors.district
    || errors.pinCode;
}
