import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { saveStaffBankDetails } from "@/lib/actions/salary";
import { splitAccountDetail } from "@/lib/payroll/accountDetail";
import { errorMessage, useRefreshSalary } from "@/lib/payroll/queries";

/** The Salary Sheet (cash) account of one person. Mount it with a key per person. */
export function BankDialog({
  staff,
  onClose,
}: {
  staff: { id: string; name: string; accountDetail: string };
  onClose: () => void;
}) {
  const refresh = useRefreshSalary();
  const [v, setV] = useState(() => splitAccountDetail(staff.accountDetail ?? ""));
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    try {
      await saveStaffBankDetails({ data: { staffId: staff.id, ...v } });
      await refresh();
      toast.success("Account details saved.");
      onClose();
    } catch (err) {
      toast.error(errorMessage(err, "Could not save the account details."));
    } finally {
      setBusy(false);
    }
  }

  const field = (label: string, key: keyof typeof v, max: number, placeholder = "") => (
    <label className="block text-xs">
      {label}
      <Input
        value={v[key]}
        maxLength={max}
        placeholder={placeholder}
        onChange={(e) => setV({ ...v, [key]: e.target.value })}
      />
    </label>
  );

  return (
    <Dialog open onOpenChange={(o) => (o ? undefined : onClose())}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Account details</DialogTitle>
          <DialogDescription>{staff.name}</DialogDescription>
        </DialogHeader>
        {field("Account holder", "accountHolderName", 120)}
        {field("Account number", "accountNumber", 20)}
        {field("Sort code", "sortCode", 12, "12-34-56")}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
