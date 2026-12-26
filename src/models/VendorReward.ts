import { Schema, model, Document, Types } from "mongoose";

/** One Vendor Reward the Super Admin gave (routes/admin/vendorRewards.ts): the history on that page. */
export interface IVendorReward extends Document {
  vendorId: Types.ObjectId;
  amount: number;
  /** Both pools right after the reward was added. */
  holdAfter: number;
  housePoolAfter: number;
  /** The Super Admin's username. */
  createdBy: string;
  createdAt: Date;
}

const vendorRewardSchema = new Schema<IVendorReward>(
  {
    vendorId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    amount: { type: Number, required: true },
    holdAfter: { type: Number, required: true },
    housePoolAfter: { type: Number, required: true },
    createdBy: { type: String, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
vendorRewardSchema.index({ createdAt: -1 });

export const VendorReward = model<IVendorReward>("VendorReward", vendorRewardSchema);
