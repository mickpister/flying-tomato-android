import { KeyringView } from "./keyring-view";
import { NamesPanel } from "./names-view";
import { PeopleSearch } from "./people";
import { Card } from "./ui";

export function Discover() {
  return (
    <div className="grid gap-3">
      <Card>
        <h1 className="text-xl text-fg">People</h1>
        <p className="mt-1 text-sm text-muted">
          A chat with one person stays between the two of you. There is nothing to publish. The forum is a separate room, and only the person who paid to open that room puts it up.
        </p>
      </Card>
      <PeopleSearch />
      <KeyringView />
      <NamesPanel />
    </div>
  );
}
