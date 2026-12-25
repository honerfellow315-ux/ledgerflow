import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  Banknote,
  Building2,
  ClipboardList,
  Clock,
  Eye,
  EyeOff,
  FileMinus,
  FileSpreadsheet,
  FileText,
  HardHat,
  IdCard,
  LayoutDashboard,
  LockKeyhole,
  Pencil,
  Plus,
  ListChecks,
  Receipt,
  ReceiptText,
  Settings as SettingsIcon,
  ShieldCheck,
  Trash2,
  Users as UsersIcon,
  Wallet,
} from "@/lib/icons";
import { listUsers, createUser, updateUser, deleteUser } from "@/lib/actions/users";
import {
  MODULES,
  MODULE_ACTIONS,
  MODULE_LABELS,
  ACTION_LABELS,
  fullPermissions,
  emptyPermissions,
  type Permissions,
  type Module,
  type Action,
} from "@/lib/permissions";
import { usePermissions } from "@/lib/ledger/permissions";
import { RequireView } from "@/components/app/RequireView";
import { Panel, PanelHeader, EmptyState, TableWrap } from "@/components/app/Panel";
import { SummaryCard } from "@/components/app/SummaryCard";
import { Table, TBody, TD, TH, THead, TR } from "@/components/app/DataTable";
import { ConfirmDialog } from "@/components/app/ConfirmDialog";
import { CompanyAccessDialog } from "@/components/app/users/CompanyAccessDialog";
import { CompanyAccessNames } from "@/components/app/users/CompanyAccessBadge";
import { listAllCompanyAccess } from "@/lib/actions/companyAccess";
import { unwrap, unwrapWithMessage } from "@/lib/unwrap";
import { Button } from "@/components/ui/button";
import { IconAction } from "@/components/ui/icon-action";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { MIN_PASSWORD_LENGTH, validatePassword } from "@/lib/passwordPolicy";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export const Route = createFileRoute("/users/")({
  head: () => ({
    meta: [
      { title: "Users — LedgerFlow" },
      { name: "description", content: "Manage user accounts, roles and module permissions." },
    ],
  }),
  component: UsersPage,
});

type UserRow = Awaited<ReturnType<typeof listUsers>>[number];

const MODULE_ICONS: Record<Module, typeof LayoutDashboard> = {
  dashboard: LayoutDashboard,
  clients: UsersIcon,
  companies: Building2,
  invoices: FileText,
  payments: Wallet,
  statements: ClipboardList,
  subcontracting: HardHat,
  expenses: ReceiptText,
  creditNotes: FileMinus,
  hours: Clock,
  niHours: Clock,
  salary: Banknote,
  timesheets: ListChecks,
  staff: IdCard,
  reports: Receipt,
  payroll: FileSpreadsheet,
  settings: SettingsIcon,
  tasks: ClipboardList,
  followUps: ClipboardList,
  siteSheet: FileSpreadsheet,
};

function UsersPage() {
  // Admin-only screen — RequireView here gates on the "dashboard" view module
  // being irrelevant; the real gate is isAdmin, checked below.
  return (
    <RequireView module="dashboard">
      <UsersPageContent />
    </RequireView>
  );
}

function UsersPageContent() {
  const { isAdmin, ready } = usePermissions();
  const qc = useQueryClient();
  const usersQ = useQuery({ queryKey: ["users"], queryFn: () => listUsers() });
  const accessQ = useQuery({
    queryKey: ["users", "company-access"],
    queryFn: () => unwrap(listAllCompanyAccess()),
  });

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<UserRow | null>(null);
  const [toDelete, setToDelete] = useState<UserRow | null>(null);
  const [accessFor, setAccessFor] = useState<UserRow | null>(null);

  const deleteMutation = useMutation({
    mutationFn: (id: string) => unwrapWithMessage(deleteUser({ data: { id } })),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["users"] });
      toast.success("User deleted.");
    },
    onError: (err: unknown) => toast.error(err instanceof Error ? err.message : "Delete failed."),
  });

  if (!ready) return null;

  if (!isAdmin) {
    return (
      <Panel>
        <EmptyState
          title="You don't have access to this"
          description="Only administrators can manage users."
        />
      </Panel>
    );
  }

  const rows = usersQ.data ?? [];
  const adminCount = rows.filter((u) => u.role === "admin").length;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <SummaryCard
          premium
          tone="default"
          icon={UsersIcon}
          label="Total users"
          value={rows.length.toLocaleString("en-GB")}
          sublabel="Accounts that can sign in"
        />
        <SummaryCard
          premium
          tone="success"
          icon={ShieldCheck}
          label="Admins"
          value={adminCount.toLocaleString("en-GB")}
          sublabel="Full access"
        />
        <SummaryCard
          premium
          tone="warning"
          icon={LockKeyhole}
          label="Standard users"
          value={(rows.length - adminCount).toLocaleString("en-GB")}
          sublabel="Access set by permissions"
        />
      </div>

      <Panel>
        <PanelHeader
          title="Users"
          description={`${rows.length} user account${rows.length === 1 ? "" : "s"}`}
          actions={
            <Button
              size="sm"
              onClick={() => {
                setEditing(null);
                setDialogOpen(true);
              }}
            >
              <Plus className="size-4" /> Add User
            </Button>
          }
        />

        {rows.length === 0 ? (
          <EmptyState title="No users yet" description="Add the first user account." />
        ) : (
          <TableWrap>
            <Table className="lf-log">
              <THead>
                <TR>
                  <TH>Username</TH>
                  <TH>Display Name</TH>
                  <TH>Role</TH>
                  <TH>Company access</TH>
                  <TH align="right">Actions</TH>
                </TR>
              </THead>
              <TBody>
                {rows.map((u) => (
                  <TR key={u.id}>
                    <TD>
                      <div className="flex items-center gap-2.5">
                        <span className="lf-log-avatar" aria-hidden="true">
                          {(u.displayName || u.username).slice(0, 2).toUpperCase()}
                        </span>
                        <span className="num font-medium">{u.username}</span>
                      </div>
                    </TD>
                    <TD>{u.displayName || "—"}</TD>
                    <TD>
                      <span
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold",
                          u.role === "admin"
                            ? "border-success/25 bg-success-soft text-success"
                            : "border-border-strong bg-muted text-muted-foreground",
                        )}
                      >
                        {u.role === "admin" ? (
                          <ShieldCheck className="size-3" aria-hidden="true" />
                        ) : null}
                        {u.role === "admin" ? "Admin" : "User"}
                      </span>
                    </TD>
                    <TD>
                      <CompanyAccessNames
                        role={u.role}
                        billing={accessQ.data?.[u.id]?.billing}
                        payroll={accessQ.data?.[u.id]?.payroll}
                      />
                    </TD>
                    <TD align="right">
                      <div className="flex justify-end gap-1">
                        <IconAction
                          tone="neutral"
                          icon={Building2}
                          label={`Company access for ${u.username}`}
                          tooltip="Company access"
                          onClick={() => setAccessFor(u)}
                        />
                        <IconAction
                          tone="edit"
                          icon={Pencil}
                          label={`Edit ${u.username}`}
                          onClick={() => {
                            setEditing(u);
                            setDialogOpen(true);
                          }}
                        />
                        <IconAction
                          tone="danger"
                          icon={Trash2}
                          label={`Delete ${u.username}`}
                          onClick={() => setToDelete(u)}
                        />
                      </div>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </TableWrap>
        )}
      </Panel>

      <UserDialog open={dialogOpen} onOpenChange={setDialogOpen} user={editing} />

      <CompanyAccessDialog
        user={accessFor}
        open={!!accessFor}
        onOpenChange={(v) => !v && setAccessFor(null)}
      />

      <ConfirmDialog
        open={!!toDelete}
        onOpenChange={(v) => !v && setToDelete(null)}
        title="Delete user?"
        description={`This removes ${toDelete?.username ?? "the user"}'s account. This cannot be undone.`}
        confirmLabel="Delete user"
        onConfirm={() => {
          if (toDelete) deleteMutation.mutate(toDelete.id);
          setToDelete(null);
        }}
      />
    </div>
  );
}

function UserDialog({
  open,
  onOpenChange,
  user,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  user?: UserRow | null;
}) {
  const qc = useQueryClient();
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<"admin" | "user">("user");
  const [permissions, setPermissions] = useState<Permissions>(emptyPermissions());
  const [saving, setSaving] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  // Same rules as the server, so a rejected password is explained while typing.
  const passwordProblem = password
    ? validatePassword(password, user?.username ?? username.trim())
    : null;

  useEffect(() => {
    if (!open) return;
    setShowPassword(false);
    if (user) {
      setUsername(user.username);
      setDisplayName(user.displayName ?? "");
      setPassword("");
      setRole(user.role);
      setPermissions((user.permissions as Permissions) ?? emptyPermissions());
    } else {
      setUsername("");
      setDisplayName("");
      setPassword("");
      setRole("user");
      setPermissions(emptyPermissions());
    }
  }, [open, user]);

  // Any action other than View needs View (you cannot edit what you cannot open),
  // and removing View removes everything else for that module.
  const toggle = (module: Module, action: Action, value: boolean) => {
    setPermissions((p) => {
      const next = { ...p[module], [action]: value };
      if (action === "view" && !value) {
        for (const a of Object.keys(next) as Action[]) next[a] = false;
      } else if (action !== "view" && value && MODULE_ACTIONS[module].includes("view")) {
        next.view = true;
      }
      return { ...p, [module]: next };
    });
  };

  const applyPreset = (preset: "full" | "none") => {
    setPermissions(preset === "full" ? fullPermissions() : emptyPermissions());
  };

  const submit = async () => {
    if (!username.trim()) {
      toast.error("Username is required.");
      return;
    }
    if (!user && !password) {
      toast.error("Password is required.");
      return;
    }
    if (passwordProblem) {
      toast.error(passwordProblem);
      return;
    }

    setSaving(true);
    try {
      if (user) {
        await unwrapWithMessage(
          updateUser({
            data: {
              id: user.id,
              patch: {
                displayName: displayName.trim(),
                role,
                permissions,
                ...(password ? { password } : {}),
              },
            },
          }),
        );
        toast.success("User updated.");
      } else {
        await unwrapWithMessage(
          createUser({
            data: {
              username: username.trim(),
              password,
              displayName: displayName.trim(),
              role,
              permissions,
            },
          }),
        );
        toast.success("User created.");
      }
      await qc.invalidateQueries({ queryKey: ["users"] });
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Save failed.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <div className="flex items-center gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-primary to-primary-emphasis text-primary-foreground shadow-[0_4px_14px_-4px_oklch(0.4_0.1_192/0.55)] ring-1 ring-white/10">
              <ShieldCheck className="size-4.5" />
            </span>
            <div>
              <DialogTitle>{user ? "Edit User" : "Add User"}</DialogTitle>
              <DialogDescription className="mt-0.5">
                Set login details and choose exactly what this user can view, create, edit or
                delete.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="grid gap-3 py-2 sm:grid-cols-2">
          <div>
            <Label className="text-xs">Username</Label>
            <Input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              disabled={!!user}
              placeholder="e.g. jsmith"
            />
          </div>
          <div>
            <Label className="text-xs">Display Name</Label>
            <Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
          </div>
          <div>
            <Label className="text-xs">
              Password{" "}
              {user ? <span className="text-muted-foreground">(leave blank to keep)</span> : null}
            </Label>
            <div className="relative">
              <Input
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                className="pr-10"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={user ? "••••••••" : `At least ${MIN_PASSWORD_LENGTH} characters`}
                aria-invalid={Boolean(passwordProblem)}
              />
              <button
                type="button"
                className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-muted-foreground hover:text-foreground"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? "Hide password" : "Show password"}
              >
                {showPassword ? (
                  <EyeOff className="size-4" aria-hidden="true" />
                ) : (
                  <Eye className="size-4" aria-hidden="true" />
                )}
              </button>
            </div>
            {passwordProblem ? (
              <p className="mt-1 text-[11px] text-destructive">{passwordProblem}</p>
            ) : null}
          </div>
          <div>
            <Label className="text-xs">Role</Label>
            <Select value={role} onValueChange={(v) => setRole(v as "admin" | "user")}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="user">User</SelectItem>
                <SelectItem value="admin">Admin</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        {role === "admin" ? (
          <p className="flex items-center gap-2.5 rounded-lg border border-dashed border-border-strong bg-gradient-to-r from-accent/60 to-transparent px-3.5 py-2.5 text-xs text-muted-foreground">
            <ShieldCheck className="size-4 shrink-0 text-primary" />
            Admins bypass all permission checks below — every module and action is automatically
            allowed.
          </p>
        ) : (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="flex size-6 items-center justify-center rounded-md bg-accent text-accent-foreground">
                  <LockKeyhole className="size-3.5" />
                </span>
                <Label className="text-xs font-semibold tracking-wide text-foreground">
                  Module Permissions
                </Label>
              </div>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 rounded-full border-border-strong bg-surface px-3 text-[11px] font-medium text-muted-foreground transition-colors hover:border-destructive/40 hover:text-destructive"
                  onClick={() => applyPreset("none")}
                >
                  Clear all
                </Button>
                <Button
                  type="button"
                  size="sm"
                  className="h-7 rounded-full bg-gradient-to-r from-primary to-primary-emphasis px-3 text-[11px] font-semibold text-primary-foreground shadow-[0_4px_14px_-4px_oklch(0.4_0.1_192/0.5)] transition-shadow hover:shadow-[0_6px_18px_-4px_oklch(0.4_0.1_192/0.6)]"
                  onClick={() => applyPreset("full")}
                >
                  Grant all
                </Button>
              </div>
            </div>

            <div className="max-h-80 space-y-1.5 overflow-y-auto rounded-xl border border-border bg-surface-muted/50 p-1.5">
              {MODULES.map((module) => {
                const Icon = MODULE_ICONS[module];
                const actions = MODULE_ACTIONS[module];
                const granted = actions.filter((a) => permissions[module]?.[a] === true).length;
                const allGranted = granted === actions.length;
                return (
                  <div
                    key={module}
                    className={cn(
                      "group flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border px-3 py-2.5 transition-all duration-150",
                      allGranted
                        ? "border-primary/25 bg-gradient-to-r from-accent/70 to-surface shadow-[0_1px_2px_oklch(0.25_0.03_255/0.04)]"
                        : "border-transparent bg-surface hover:border-border hover:shadow-panel",
                    )}
                  >
                    <div className="flex min-w-[9.5rem] items-center gap-2.5">
                      <span
                        className={cn(
                          "flex size-7 shrink-0 items-center justify-center rounded-md transition-colors",
                          allGranted
                            ? "bg-primary text-primary-foreground"
                            : "bg-accent text-accent-foreground",
                        )}
                      >
                        <Icon className="size-3.5" />
                      </span>
                      <span className="text-[13px] font-medium text-foreground">
                        {MODULE_LABELS[module]}
                      </span>
                    </div>
                    <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1.5">
                      {actions.map((action) => (
                        <label
                          key={action}
                          className="flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-muted-foreground"
                        >
                          <Switch
                            checked={permissions[module]?.[action] === true}
                            onCheckedChange={(v) => toggle(module, action, v === true)}
                            className="scale-[0.85]"
                          />
                          {ACTION_LABELS[action]}
                        </label>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={saving}>
            {saving ? "Saving…" : user ? "Save Changes" : "Create User"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
