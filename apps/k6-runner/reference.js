import http from "k6/http";

export const options = {
  scenarios: {
    reference: { executor: "constant-vus", vus: 50, duration: "3s" },
  },
};

export default function () {
  http.get(`${__ENV.REFERENCE_URL}/health`);
}
