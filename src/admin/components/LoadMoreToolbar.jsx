// ============================================================================
// Переиспользуемый футер пагинации для таблиц Admin Studio (`LoadMoreToolbar`)
// ============================================================================

function LoadMoreToolbar({ hasMore, isLoading, onLoadMore, showLoadingText = false }) {
	if (!hasMore) return null;

	return (
		<div className="admin-toolbar">
			<button
				type="button"
				className="admin-btn admin-btn-ghost"
				disabled={isLoading}
				onClick={onLoadMore}
			>
				{showLoadingText && isLoading ? "Loading..." : "Load More"}
			</button>
		</div>
	);
}

export default LoadMoreToolbar;
