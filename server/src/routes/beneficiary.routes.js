import { Router } from "express";
import { authenticate } from "../middleware/authenticate.js";
import * as beneficiaries from "../controllers/beneficiary.controller.js";
export const beneficiaryRouter = Router();
beneficiaryRouter.use(authenticate);
beneficiaryRouter.get("/", beneficiaries.listBeneficiaries);
beneficiaryRouter.post("/", beneficiaries.addBeneficiary);
beneficiaryRouter.patch("/:id", beneficiaries.updateBeneficiary);
beneficiaryRouter.delete("/:id", beneficiaries.removeBeneficiary);
