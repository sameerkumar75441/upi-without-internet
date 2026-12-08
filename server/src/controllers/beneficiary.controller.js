import { Beneficiary, Wallet } from "../models/index.js";
const validVpa = (value) =>
  /^[a-z0-9][a-z0-9._-]{1,30}@[a-z][a-z0-9-]{1,30}$/.test(
    String(value || "").toLowerCase(),
  );
export async function listBeneficiaries(req, res) {
  const beneficiaries = await Beneficiary.find({
    ownerWalletId: req.wallet._id,
  }).sort({ createdAt: -1 });
  res.json({ items: beneficiaries });
}
export async function addBeneficiary(req, res) {
  const beneficiaryVpa = String(req.body.beneficiaryVpa || "")
    .toLowerCase()
    .trim();
  if (!validVpa(beneficiaryVpa))
    return res.status(400).json({ error: "Enter a valid internal UPI ID." });
  if (beneficiaryVpa === req.wallet.vpa)
    return res.status(400).json({ error: "You cannot add your own wallet." });
  const wallet = await Wallet.findOne({
    vpa: beneficiaryVpa,
    status: "ACTIVE",
  }).populate("userId", "fullName");
  if (!wallet)
    return res
      .status(404)
      .json({ error: "Internal simulated UPI ID not found." });
  try {
    const beneficiary = await Beneficiary.create({
      ownerWalletId: req.wallet._id,
      beneficiaryWalletId: wallet._id,
      beneficiaryVpa,
      displayName: String(
        req.body.displayName || wallet.userId.fullName,
      ).trim(),
      isVerified: true,
    });
    res.status(201).json({ beneficiary });
  } catch (error) {
    if (error.code === 11000)
      return res
        .status(409)
        .json({ error: "This beneficiary already exists." });
    throw error;
  }
}
export async function updateBeneficiary(req, res) {
  const displayName = String(req.body.displayName || "").trim();
  if (!displayName || displayName.length > 80)
    return res.status(400).json({ error: "Enter a valid display name." });
  const beneficiary = await Beneficiary.findOneAndUpdate(
    { _id: req.params.id, ownerWalletId: req.wallet._id },
    { $set: { displayName } },
    { new: true },
  );
  if (!beneficiary)
    return res.status(404).json({ error: "Beneficiary not found." });
  res.json({ beneficiary });
}
export async function removeBeneficiary(req, res) {
  const beneficiary = await Beneficiary.findOneAndDelete({
    _id: req.params.id,
    ownerWalletId: req.wallet._id,
  });
  if (!beneficiary)
    return res.status(404).json({ error: "Beneficiary not found." });
  res.status(204).end();
}
