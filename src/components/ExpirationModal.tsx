interface ExpirationModalProps {
    onClose: () => void;
    onSelect: (expireIn: number) => void;
}

const ExpirationModal: React.FC<ExpirationModalProps> = ({ onClose, onSelect }) => {
    return (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
            <div className="bg-white rounded-lg p-6 shadow-lg w-80">
                <h2 className="mb-4 text-lg font-bold">选择延长期时间</h2>
                <button className="m-1 p-2 bg-blue-500 text-white rounded hover:bg-blue-600" onClick={() => onSelect(1)}>2小时</button>
                <button className="m-1 p-2 bg-blue-500 text-white rounded hover:bg-blue-600" onClick={() => onSelect(2)}>4小时</button>
                <button className="m-1 p-2 bg-blue-500 text-white rounded hover:bg-blue-600" onClick={() => onSelect(3)}>1天</button>
                <button className="m-1 p-2 bg-blue-500 text-white rounded hover:bg-blue-600" onClick={() => onSelect(4)}>3天</button>
                <button className="m-1 p-2 bg-blue-500 text-white rounded hover:bg-blue-600" onClick={() => onSelect(5)}>7天</button>
                <button className="m-1 p-2 bg-blue-500 text-white rounded hover:bg-blue-600" onClick={() => onSelect(6)}>30天</button>
                <button className="m-1 p-2 bg-red-500 text-white rounded hover:bg-red-600" onClick={onClose}>关闭</button>
            </div>
        </div>
    );
};

export default ExpirationModal; 