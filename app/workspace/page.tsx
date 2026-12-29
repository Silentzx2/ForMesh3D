import { redirect } from 'next/navigation';

export default function WorkspacePage() {
  // Bare /workspace always opens the Generate tool; never show an empty dashboard
  redirect('/workspace/generate');
}
