import { useCurrentUser } from '@conloca/content-api-client';
import { Avatar, User01Icon } from '@conloca/ui';

export function UserAvatar() {
  const { data, isLoading } = useCurrentUser();

  if (isLoading) return null;

  if (!data?.authenticated || !data.user) {
    return (
      <div className="flex items-center gap-2 text-muted" title="Not authenticated">
        <User01Icon className="h-5 w-5" />
      </div>
    );
  }

  return <Avatar name={data.user.email} />;
}
